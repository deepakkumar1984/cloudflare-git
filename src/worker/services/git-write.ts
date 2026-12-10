import { applyPatch, structuredPatch } from "diff";
import type {
  ArtifactsCommit,
  ArtifactsRepoLike,
  ArtifactsTreeEntryType,
  GitStorage,
  MergeBranchesInput,
  MergeBranchesResult,
} from "@worker/artifacts/types";
import { stripTokenExpiry } from "@worker/artifacts/types";
import { conflict, notFound } from "@worker/lib/errors";
import {
  encodePktLine,
  parseInfoRefs,
  parsePktLines,
  type DiscoveredRefs,
} from "./git-direct-import";

const ZERO_SHA = "0".repeat(40);
const SHA_RE = /^[0-9a-f]{40}$/;
const FLUSH_PKT = new Uint8Array([0x30, 0x30, 0x30, 0x30]); // "0000"
const MAX_MERGE_TREE_ENTRIES = 10_000;
const MAX_MERGE_DEPTH = 50;
const MAX_MERGE_BLOB_BYTES = 1_048_576;
const REQUEST_TIMEOUT_MS = 60_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type GitObjectType = "commit" | "tree" | "blob";

const PACK_TYPE_CODE: Record<GitObjectType, number> = {
  commit: 1,
  tree: 2,
  blob: 3,
};

export interface TreeBuildEntry {
  name: string;
  mode: string;
  hash: string;
  type: ArtifactsTreeEntryType;
}

export interface CommitBuildInput {
  treeHash: string;
  parents: string[];
  author: { name: string; email: string };
  committer?: { name: string; email: string };
  timestamp: number;
  message: string;
}

export interface PackObject {
  type: GitObjectType;
  data: Uint8Array;
}

export interface RefUpdateCommand {
  oldSha: string;
  newSha: string;
  ref: string;
}

export interface MergedFileEntry {
  mode: string;
  hash: string;
  type: ArtifactsTreeEntryType;
  /** Present only when a 3-way line merge produced new file bytes. */
  newContent?: Uint8Array;
}

export type ThreeWayMergeOutcome =
  | {
      ok: true;
      files: Map<string, MergedFileEntry>;
      knownTreeHashes: Set<string>;
    }
  | {
      ok: false;
      conflicts: string[];
    };

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  if (!SHA_RE.test(hex)) {
    throw new Error(`Invalid SHA-1 hex: ${hex}`);
  }
  const out = new Uint8Array(20);
  for (let i = 0; i < 20; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

async function sha1Bytes(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-1", copy.buffer);
  return new Uint8Array(digest);
}

export async function hashGitObject(
  type: GitObjectType,
  content: Uint8Array
): Promise<string> {
  const header = encoder.encode(`${type} ${content.byteLength}\0`);
  const payload = concatBytes([header, content]);
  return bytesToHex(await sha1Bytes(payload));
}

function canonicalGitMode(mode: string, type: ArtifactsTreeEntryType): string {
  const stripped = mode.replace(/^0+/, "");
  if (stripped) return stripped;
  switch (type) {
    case "tree":
      return "40000";
    case "exec":
      return "100755";
    case "symlink":
      return "120000";
    case "gitlink":
      return "160000";
    default:
      return "100644";
  }
}

/**
 * Git sorts tree entries by raw UTF-8 byte order, treating directory ("tree")
 * entries as if they had a trailing "/".
 */
export function gitTreeSortCompare(
  a: Pick<TreeBuildEntry, "name" | "type">,
  b: Pick<TreeBuildEntry, "name" | "type">
): number {
  const aBytes = encoder.encode(a.type === "tree" ? `${a.name}/` : a.name);
  const bBytes = encoder.encode(b.type === "tree" ? `${b.name}/` : b.name);
  const len = Math.min(aBytes.byteLength, bBytes.byteLength);
  for (let i = 0; i < len; i += 1) {
    const diff = aBytes[i]! - bBytes[i]!;
    if (diff !== 0) return diff;
  }
  return aBytes.byteLength - bBytes.byteLength;
}

export function serializeGitTree(entries: TreeBuildEntry[]): Uint8Array {
  const sorted = [...entries].sort(gitTreeSortCompare);
  const parts: Uint8Array[] = [];
  for (const entry of sorted) {
    const mode = canonicalGitMode(entry.mode, entry.type);
    parts.push(encoder.encode(`${mode} ${entry.name}\0`));
    parts.push(hexToBytes(entry.hash));
  }
  return concatBytes(parts);
}

function sanitizeIdentityField(value: string, fallback: string): string {
  const cleaned = value.replace(/[\r\n<>]/g, "").trim();
  return cleaned || fallback;
}

export function serializeGitCommit(input: CommitBuildInput): Uint8Array {
  const committer = input.committer ?? input.author;
  const authorName = sanitizeIdentityField(input.author.name, "User");
  const authorEmail = sanitizeIdentityField(
    input.author.email,
    "user@localhost"
  );
  const committerName = sanitizeIdentityField(committer.name, authorName);
  const committerEmail = sanitizeIdentityField(committer.email, authorEmail);
  const ts = Math.floor(input.timestamp);
  const lines = [`tree ${input.treeHash}`];
  for (const parent of input.parents) {
    lines.push(`parent ${parent}`);
  }
  lines.push(`author ${authorName} <${authorEmail}> ${ts} +0000`);
  lines.push(`committer ${committerName} <${committerEmail}> ${ts} +0000`);
  lines.push("");
  const message = input.message.endsWith("\n")
    ? input.message
    : `${input.message}\n`;
  return encoder.encode(`${lines.join("\n")}\n${message}`);
}

async function zlibDeflate(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new CompressionStream("deflate");
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(copy).then(() => writer.close());
  const bufferPromise = new Response(stream.readable).arrayBuffer();
  await writePromise;
  return new Uint8Array(await bufferPromise);
}

function encodePackObjectHeader(type: GitObjectType, size: number): Uint8Array {
  const bytes: number[] = [];
  let remaining = size;
  let first = (PACK_TYPE_CODE[type] << 4) | (remaining & 0x0f);
  remaining = Math.floor(remaining / 16);
  if (remaining > 0) first |= 0x80;
  bytes.push(first);
  while (remaining > 0) {
    let next = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) next |= 0x80;
    bytes.push(next);
  }
  return new Uint8Array(bytes);
}

export async function buildPackfile(
  objects: PackObject[]
): Promise<Uint8Array<ArrayBuffer>> {
  const header = new Uint8Array(12);
  header.set([0x50, 0x41, 0x43, 0x4b], 0); // "PACK"
  const view = new DataView(header.buffer);
  view.setUint32(4, 2, false); // version 2
  view.setUint32(8, objects.length, false);

  const parts: Uint8Array[] = [header];
  for (const object of objects) {
    parts.push(encodePackObjectHeader(object.type, object.data.byteLength));
    parts.push(await zlibDeflate(object.data));
  }

  const body = concatBytes(parts);
  const checksum = await sha1Bytes(body);
  return concatBytes([body, checksum]);
}

/* -------------------------------------------------------------------------- */
/* 3-way tree & commuting text merge                                          */
/* -------------------------------------------------------------------------- */

interface FlatMergeEntry {
  hash: string;
  mode: string;
  type: ArtifactsTreeEntryType;
}

async function flattenTreeForMerge(
  repo: ArtifactsRepoLike,
  rootHash: string,
  knownTreeHashes: Set<string>
): Promise<{ entries: Map<string, FlatMergeEntry>; truncated: boolean }> {
  const entries = new Map<string, FlatMergeEntry>();
  let truncated = false;
  let visited = 0;

  async function walk(treeHash: string, prefix: string, depth: number) {
    if (depth > MAX_MERGE_DEPTH || visited > MAX_MERGE_TREE_ENTRIES) {
      truncated = true;
      return;
    }
    knownTreeHashes.add(treeHash);
    const children = await repo.readTree(treeHash);
    if (!children) return;
    for (const child of children) {
      visited += 1;
      if (visited > MAX_MERGE_TREE_ENTRIES) {
        truncated = true;
        return;
      }
      const path = prefix ? `${prefix}/${child.name}` : child.name;
      if (child.type === "tree") {
        await walk(child.hash, path, depth + 1);
      } else {
        entries.set(path, {
          hash: child.hash,
          mode: canonicalGitMode(child.mode, child.type),
          type: child.type,
        });
      }
    }
  }

  await walk(rootHash, "", 0);
  return { entries, truncated };
}

function sameEntry(
  a: FlatMergeEntry | undefined,
  b: FlatMergeEntry | undefined
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.hash === b.hash && a.mode === b.mode && a.type === b.type;
}

function isBinaryBytes(bytes: Uint8Array): boolean {
  return bytes.subarray(0, Math.min(bytes.byteLength, 8_192)).includes(0);
}

async function readTextBlob(
  repo: ArtifactsRepoLike,
  hash: string
): Promise<string | null> {
  const blob = await repo.readBlob(hash);
  if (!blob || blob.size > MAX_MERGE_BLOB_BYTES) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (isBinaryBytes(bytes)) return null;
  return decoder.decode(bytes);
}

async function tryThreeWayTextMerge(
  repo: ArtifactsRepoLike,
  path: string,
  base: FlatMergeEntry,
  target: FlatMergeEntry,
  source: FlatMergeEntry
): Promise<Uint8Array | null> {
  if (
    base.mode !== target.mode ||
    base.mode !== source.mode ||
    (base.type !== "blob" && base.type !== "exec") ||
    target.type !== base.type ||
    source.type !== base.type
  ) {
    return null;
  }

  const [baseText, targetText, sourceText] = await Promise.all([
    readTextBlob(repo, base.hash),
    readTextBlob(repo, target.hash),
    readTextBlob(repo, source.hash),
  ]);
  if (baseText === null || targetText === null || sourceText === null) {
    return null;
  }

  const patchBaseToSource = structuredPatch(
    path,
    path,
    baseText,
    sourceText,
    "",
    "",
    { context: 3 }
  );
  const patchBaseToTarget = structuredPatch(
    path,
    path,
    baseText,
    targetText,
    "",
    "",
    { context: 3 }
  );
  const mergedFromTarget = applyPatch(targetText, patchBaseToSource, {
    fuzzFactor: 0,
  });
  const mergedFromSource = applyPatch(sourceText, patchBaseToTarget, {
    fuzzFactor: 0,
  });
  if (
    mergedFromTarget === false ||
    mergedFromSource === false ||
    mergedFromTarget !== mergedFromSource
  ) {
    return null;
  }
  return encoder.encode(mergedFromTarget);
}

function findDirectoryFileCollisions(paths: Iterable<string>): string[] {
  const pathSet = new Set(paths);
  const collisions = new Set<string>();
  for (const path of pathSet) {
    const parts = path.split("/");
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]!;
      if (pathSet.has(prefix)) {
        collisions.add(prefix);
        collisions.add(path);
      }
    }
  }
  return [...collisions].sort();
}

export async function computeThreeWayMerge(
  repo: ArtifactsRepoLike,
  baseSha: string,
  targetSha: string,
  sourceSha: string
): Promise<ThreeWayMergeOutcome> {
  const [baseCommit, targetCommit, sourceCommit] = await Promise.all([
    repo.readCommit(baseSha),
    repo.readCommit(targetSha),
    repo.readCommit(sourceSha),
  ]);
  if (!baseCommit || !targetCommit || !sourceCommit) {
    throw notFound("One of the merge commits could not be read");
  }

  const knownTreeHashes = new Set<string>();
  const [baseFlat, targetFlat, sourceFlat] = await Promise.all([
    flattenTreeForMerge(repo, baseCommit.treeHash, knownTreeHashes),
    flattenTreeForMerge(repo, targetCommit.treeHash, knownTreeHashes),
    flattenTreeForMerge(repo, sourceCommit.treeHash, knownTreeHashes),
  ]);
  if (baseFlat.truncated || targetFlat.truncated || sourceFlat.truncated) {
    throw conflict(
      "This repository tree is too large for web merge. Merge locally and push."
    );
  }

  const allPaths = new Set<string>([
    ...baseFlat.entries.keys(),
    ...targetFlat.entries.keys(),
    ...sourceFlat.entries.keys(),
  ]);

  const files = new Map<string, MergedFileEntry>();
  const conflicts: string[] = [];

  for (const path of [...allPaths].sort()) {
    const b = baseFlat.entries.get(path);
    const t = targetFlat.entries.get(path);
    const s = sourceFlat.entries.get(path);

    if (sameEntry(t, s)) {
      if (t) files.set(path, { ...t });
      continue;
    }
    if (sameEntry(b, t)) {
      if (s) files.set(path, { ...s });
      continue;
    }
    if (sameEntry(b, s)) {
      if (t) files.set(path, { ...t });
      continue;
    }

    if (b && t && s) {
      const mergedBytes = await tryThreeWayTextMerge(repo, path, b, t, s);
      if (mergedBytes !== null) {
        files.set(path, {
          mode: t.mode,
          hash: "",
          type: t.type,
          newContent: mergedBytes,
        });
        continue;
      }
    }

    conflicts.push(path);
  }

  for (const path of findDirectoryFileCollisions(files.keys())) {
    if (!conflicts.includes(path)) conflicts.push(path);
  }

  if (conflicts.length > 0) {
    conflicts.sort();
    return { ok: false, conflicts };
  }

  return { ok: true, files, knownTreeHashes };
}

/**
 * Turns a flat map of merged file entries into Git tree objects and blob
 * objects ready for packing. Unchanged trees already in `knownTreeHashes`
 * are omitted from the returned object list.
 */
export async function buildGitTreeObjects(
  files: Map<string, MergedFileEntry>,
  knownTreeHashes: ReadonlySet<string>
): Promise<{ rootTreeHash: string; objects: PackObject[] }> {
  interface DirNode {
    files: Map<string, MergedFileEntry>;
    dirs: Map<string, DirNode>;
  }

  const root: DirNode = { files: new Map(), dirs: new Map() };
  for (const [path, entry] of files) {
    const parts = path.split("/").filter(Boolean);
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const segment = parts[i]!;
      let child = node.dirs.get(segment);
      if (!child) {
        child = { files: new Map(), dirs: new Map() };
        node.dirs.set(segment, child);
      }
      node = child;
    }
    node.files.set(parts.at(-1)!, entry);
  }

  const objects: PackObject[] = [];
  const emitted = new Set<string>();

  async function writeDir(node: DirNode): Promise<string> {
    const entries: TreeBuildEntry[] = [];
    for (const [name, entry] of node.files) {
      let hash = entry.hash;
      if (entry.newContent !== undefined) {
        hash = await hashGitObject("blob", entry.newContent);
        if (!emitted.has(hash)) {
          emitted.add(hash);
          objects.push({ type: "blob", data: entry.newContent });
        }
      }
      entries.push({
        name,
        mode: entry.mode,
        hash,
        type: entry.type,
      });
    }
    for (const [dirName, child] of node.dirs) {
      const childHash = await writeDir(child);
      entries.push({
        name: dirName,
        mode: "40000",
        hash: childHash,
        type: "tree",
      });
    }

    const treeData = serializeGitTree(entries);
    const treeHash = await hashGitObject("tree", treeData);
    if (!knownTreeHashes.has(treeHash) && !emitted.has(treeHash)) {
      emitted.add(treeHash);
      objects.push({ type: "tree", data: treeData });
    }
    return treeHash;
  }

  const rootTreeHash = await writeDir(root);
  return { rootTreeHash, objects };
}

/* -------------------------------------------------------------------------- */
/* Git Smart HTTP v1 git-receive-pack ref updates                             */
/* -------------------------------------------------------------------------- */

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

async function discoverReceivePack(
  remoteUrl: string,
  authorization: string
): Promise<DiscoveredRefs> {
  const url = `${stripTrailingSlashes(remoteUrl)}/info/refs?service=git-receive-pack`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: authorization,
        Accept: "application/x-git-receive-pack-advertisement",
        "User-Agent": "cloudflare-git",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw conflict("Git storage could not be reached");
  }
  if (response.status >= 300 && response.status < 400) {
    throw conflict("Git storage returned an unexpected redirect");
  }
  if (!response.ok) {
    throw conflict(`Git storage rejected ref discovery (${response.status})`);
  }
  return parseInfoRefs(
    new Uint8Array(await response.arrayBuffer()),
    "git-receive-pack"
  );
}

export function parseRefUpdateStatus(
  bytes: Uint8Array,
  expectedRefs: string[],
  expectReportStatus: boolean
): void {
  if (!expectReportStatus && bytes.byteLength === 0) return;

  const lines = parsePktLines(bytes);
  let sawUnpackOk = false;
  const okRefs = new Set<string>();
  const rejected: string[] = [];

  for (const line of lines) {
    if (line.type !== "data") continue;
    const text = decoder.decode(line.bytes).replace(/\r?\n$/, "");
    if (text.startsWith("unpack ")) {
      const status = text.slice("unpack ".length).trim();
      if (status === "ok") {
        sawUnpackOk = true;
      } else {
        throw conflict(`Git storage failed to unpack objects: ${status}`);
      }
    } else if (text.startsWith("ok ")) {
      okRefs.add(text.slice(3).trim());
    } else if (text.startsWith("ng ")) {
      rejected.push(text.slice(3).trim());
    } else if (text.startsWith("ERR ")) {
      throw conflict(text.slice(4).trim() || "Git storage rejected the update");
    }
  }

  if (rejected.length > 0) {
    throw conflict(
      `Git ref update rejected: ${rejected.slice(0, 3).join("; ")}`
    );
  }
  if (expectReportStatus) {
    const allConfirmed =
      expectedRefs.length > 0 && expectedRefs.every((ref) => okRefs.has(ref));
    if (!allConfirmed && !sawUnpackOk) {
      throw conflict("Git storage did not confirm the ref update");
    }
  }
}

export async function pushRefCommands(
  remoteUrl: string,
  token: string,
  commands: RefUpdateCommand[],
  packObjects?: PackObject[]
): Promise<DiscoveredRefs> {
  if (commands.length === 0) {
    throw new Error("At least one ref update command is required");
  }
  const authorization = `Bearer ${stripTokenExpiry(token)}`;
  const discovered = await discoverReceivePack(remoteUrl, authorization);

  const hasDelete = commands.some((cmd) => cmd.newSha === ZERO_SHA);
  if (
    hasDelete &&
    discovered.capabilities.size > 0 &&
    !discovered.capabilities.has("delete-refs")
  ) {
    throw conflict("Git storage does not allow deleting refs over HTTP");
  }

  const expectReportStatus =
    discovered.capabilities.size === 0 ||
    discovered.capabilities.has("report-status");
  const clientCaps = expectReportStatus ? ["report-status"] : [];

  const headerParts: Uint8Array[] = [];
  commands.forEach((cmd, index) => {
    const suffix =
      index === 0 && clientCaps.length > 0 ? `\0${clientCaps.join(" ")}` : "";
    headerParts.push(
      encodePktLine(`${cmd.oldSha} ${cmd.newSha} ${cmd.ref}${suffix}\n`)
    );
  });
  headerParts.push(FLUSH_PKT);

  const allDeletes = commands.every((cmd) => cmd.newSha === ZERO_SHA);
  let body: Uint8Array<ArrayBuffer>;
  if (allDeletes) {
    body = concatBytes(headerParts);
  } else {
    const packfile = await buildPackfile(packObjects ?? []);
    body = concatBytes([...headerParts, packfile]);
  }

  const receiveUrl = `${stripTrailingSlashes(remoteUrl)}/git-receive-pack`;
  let response: Response;
  try {
    response = await fetch(receiveUrl, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/x-git-receive-pack-request",
        Accept: "application/x-git-receive-pack-result",
        "User-Agent": "cloudflare-git",
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw conflict("Could not reach Git storage to update refs");
  }
  if (response.status >= 300 && response.status < 400) {
    throw conflict("Git storage returned an unexpected redirect");
  }
  if (!response.ok) {
    throw conflict(`Git storage rejected the ref update (${response.status})`);
  }

  const statusBytes = new Uint8Array(await response.arrayBuffer());
  parseRefUpdateStatus(
    statusBytes,
    commands.map((cmd) => cmd.ref),
    expectReportStatus
  );
  return discovered;
}

export async function createRemoteRef(
  storage: GitStorage,
  repoName: string,
  ref: string,
  sha: string
): Promise<void> {
  const info = await storage.getRepositoryInfo(repoName);
  const token = await storage.createToken(repoName, "write", 120);
  try {
    await pushRefCommands(info.remote, token.plaintext, [
      { oldSha: ZERO_SHA, newSha: sha, ref },
    ]);
  } finally {
    await storage.revokeToken(repoName, token.id).catch(() => false);
  }
}

export async function deleteRemoteRef(
  storage: GitStorage,
  repoName: string,
  ref: string,
  expectedOldSha?: string
): Promise<void> {
  const info = await storage.getRepositoryInfo(repoName);
  const token = await storage.createToken(repoName, "write", 120);
  try {
    let oldSha = expectedOldSha;
    if (!oldSha) {
      const authorization = `Bearer ${stripTokenExpiry(token.plaintext)}`;
      const discovered = await discoverReceivePack(info.remote, authorization);
      oldSha = discovered.refs.find((item) => item.name === ref)?.sha;
      if (!oldSha) {
        throw notFound("Branch not found in repository");
      }
    }
    await pushRefCommands(info.remote, token.plaintext, [
      { oldSha, newSha: ZERO_SHA, ref },
    ]);
  } finally {
    await storage.revokeToken(repoName, token.id).catch(() => false);
  }
}

export async function mergeRemoteBranches(
  storage: GitStorage,
  repoName: string,
  input: MergeBranchesInput
): Promise<MergeBranchesResult> {
  const targetRef = `refs/heads/${input.targetBranch}`;

  if (input.strategy === "fast_forward") {
    if (input.targetSha !== input.baseSha) {
      throw conflict(
        "Target branch has diverged from the source branch. Use a merge commit instead."
      );
    }
    const sourceCommit = await storage.readCommit(repoName, input.sourceSha);
    if (!sourceCommit) throw notFound("Source commit not found");

    const info = await storage.getRepositoryInfo(repoName);
    const token = await storage.createToken(repoName, "write", 120);
    try {
      await pushRefCommands(info.remote, token.plaintext, [
        { oldSha: input.targetSha, newSha: input.sourceSha, ref: targetRef },
      ]);
    } finally {
      await storage.revokeToken(repoName, token.id).catch(() => false);
    }

    return {
      sha: input.sourceSha,
      detection: "fast_forward",
      commit: sourceCommit,
    };
  }

  const timestamp = Math.floor(Date.now() / 1_000);
  const prepared = await storage.withRepository(repoName, async (repo) => {
    let treeHash: string;
    let objects: PackObject[] = [];

    if (input.targetSha === input.baseSha) {
      const sourceCommit = await repo.readCommit(input.sourceSha);
      if (!sourceCommit) throw notFound("Source commit not found");
      treeHash = sourceCommit.treeHash;
    } else {
      const outcome = await computeThreeWayMerge(
        repo,
        input.baseSha,
        input.targetSha,
        input.sourceSha
      );
      if (!outcome.ok) {
        throw conflict(
          `Merge conflicts in ${outcome.conflicts.length} file${outcome.conflicts.length === 1 ? "" : "s"}. Resolve them locally and push.`,
          { conflicts: outcome.conflicts }
        );
      }
      const built = await buildGitTreeObjects(
        outcome.files,
        outcome.knownTreeHashes
      );
      treeHash = built.rootTreeHash;
      objects = built.objects;
    }

    const commitData = serializeGitCommit({
      treeHash,
      parents: [input.targetSha, input.sourceSha],
      author: input.author,
      committer: input.author,
      timestamp,
      message: input.message,
    });
    const commitHash = await hashGitObject("commit", commitData);
    objects.push({ type: "commit", data: commitData });

    const commit: ArtifactsCommit = {
      hash: commitHash,
      treeHash,
      message: input.message.replace(/\n$/, ""),
      author: input.author,
      committer: input.author,
      parents: [input.targetSha, input.sourceSha],
      authoredAt: timestamp,
      committedAt: timestamp,
    };

    return { commit, objects };
  });

  const info = await storage.getRepositoryInfo(repoName);
  const token = await storage.createToken(repoName, "write", 120);
  try {
    await pushRefCommands(
      info.remote,
      token.plaintext,
      [
        {
          oldSha: input.targetSha,
          newSha: prepared.commit.hash,
          ref: targetRef,
        },
      ],
      prepared.objects
    );
  } finally {
    await storage.revokeToken(repoName, token.id).catch(() => false);
  }

  return {
    sha: prepared.commit.hash,
    detection: "merge_commit",
    commit: prepared.commit,
  };
}
