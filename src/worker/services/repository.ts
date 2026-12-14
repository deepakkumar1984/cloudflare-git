import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { chunkRows, COMMIT_UPSERT_BATCH_ROWS, writeBatch } from "@db/batch";
import type { Database } from "@db/client";
import {
  gitCommits,
  gitRefs,
  mergeRequests,
  projects,
  user,
  type Project,
} from "@db/schema";
import {
  MAX_INLINE_FILE_BYTES,
  MAX_LOG_COMMITS,
  MAX_PATH_SEGMENTS,
  MAX_RAW_FILE_BYTES,
  MAX_TREE_ENTRIES,
  SYNC_LEASE_SECONDS,
} from "@shared/constants";
import type {
  ArtifactsCommit,
  ArtifactsTreeEntry,
  GitStorage,
} from "@worker/artifacts";
import { badRequest, conflict, notFound, tooLarge } from "@worker/lib/errors";
import { findMergeBase, getFilePatch, listChangedFiles } from "./diff";
import { recordAudit, recordEvent } from "./events";
import {
  detectMergesForTargetPush,
  updateOpenMrsForSourcePush,
} from "./merge-detection";
import { acquireSyncLease, releaseSyncLease } from "./sync-lease";

export interface CommitMetadataInput {
  hash: string;
  treeHash?: string;
  message: string;
  author: { name: string; email: string };
  committer: { name: string; email: string };
  parents: string[];
  authoredAt: Date;
  committedAt: Date;
}

export interface CommitView {
  hash: string;
  message: string;
  author: { name: string; email: string };
  committer: { name: string; email: string };
  parents: string[];
  authoredAt: string;
  committedAt: string;
}

const SHA_RE = /^[0-9a-f]{40}$/;

export function toCommitInput(commit: ArtifactsCommit): CommitMetadataInput {
  return {
    hash: commit.hash,
    treeHash: commit.treeHash,
    message: commit.message,
    author: commit.author,
    committer: commit.committer,
    parents: commit.parents,
    authoredAt: new Date(commit.authoredAt * 1_000),
    committedAt: new Date(commit.committedAt * 1_000),
  };
}

export function commitView(commit: CommitMetadataInput): CommitView {
  return {
    hash: commit.hash,
    message: commit.message,
    author: commit.author,
    committer: commit.committer,
    parents: commit.parents,
    authoredAt: commit.authoredAt.toISOString(),
    committedAt: commit.committedAt.toISOString(),
  };
}

export async function upsertCommits(
  db: Database,
  projectId: string,
  commits: CommitMetadataInput[]
): Promise<void> {
  if (commits.length === 0) return;
  const statements = chunkRows(commits, COMMIT_UPSERT_BATCH_ROWS).map((chunk) =>
    db
      .insert(gitCommits)
      .values(
        chunk.map((commit) => ({
          projectId,
          sha: commit.hash,
          treeSha: commit.treeHash ?? "",
          message: commit.message,
          authorName: commit.author.name,
          authorEmail: commit.author.email,
          committerName: commit.committer.name,
          committerEmail: commit.committer.email,
          authoredAt: commit.authoredAt,
          committedAt: commit.committedAt,
          parents: commit.parents,
        }))
      )
      .onConflictDoUpdate({
        target: [gitCommits.projectId, gitCommits.sha],
        set: {
          treeSha: sql`coalesce(nullif(excluded.tree_sha, ''), ${gitCommits.treeSha})`,
          message: sql`excluded.message`,
          authorName: sql`excluded.author_name`,
          authorEmail: sql`excluded.author_email`,
          committerName: sql`excluded.committer_name`,
          committerEmail: sql`excluded.committer_email`,
          authoredAt: sql`excluded.authored_at`,
          committedAt: sql`excluded.committed_at`,
          parents: sql`excluded.parents`,
        },
      })
  );
  await writeBatch(db, statements);
}

export function validateRef(ref: string): string {
  const value = ref.trim();
  const shortName = value.replace(/^refs\/(heads|tags)\//, "");
  if (
    !value ||
    value.length > 255 ||
    value.startsWith("-") ||
    shortName.startsWith("-") ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.endsWith(".lock") ||
    value.includes("..") ||
    value.includes("//") ||
    value.includes("@{") ||
    value.includes("\\") ||
    // oxlint-disable-next-line no-control-regex -- control characters are rejected on purpose
    /[\u0000-\u001f\u007f]/.test(value) ||
    /[\s~^:?*[\]\\]/.test(value)
  ) {
    throw notFound("Invalid ref");
  }
  return value;
}

export function validatePath(path: string): string {
  const value = path.trim().replace(/^\/+|\/+$/g, "");
  if (!value) return "";
  if (
    value.length > 4_096 ||
    value.includes("\u0000") ||
    value.includes("\\") ||
    value.split("/").length > MAX_PATH_SEGMENTS ||
    value
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  ) {
    throw notFound("Invalid path");
  }
  return value;
}

export async function resolveBranchSha(
  db: Database,
  project: Project,
  branch: string
): Promise<string | null> {
  const value = validateRef(branch);
  if (
    value.startsWith("refs/") ||
    value.startsWith("HEAD") ||
    SHA_RE.test(value)
  ) {
    return null;
  }
  const [row] = await db
    .select({ sha: gitRefs.sha })
    .from(gitRefs)
    .where(
      and(
        eq(gitRefs.projectId, project.id),
        eq(gitRefs.refName, `refs/heads/${value}`),
        eq(gitRefs.refType, "branch"),
        isNull(gitRefs.deletedAt)
      )
    )
    .limit(1);
  return row?.sha ?? null;
}

export async function resolveRefSha(
  db: Database,
  project: Project,
  ref?: string
): Promise<string | null> {
  const value = validateRef(ref || project.defaultBranch);
  if (SHA_RE.test(value)) return value;
  const candidates = [value, `refs/heads/${value}`, `refs/tags/${value}`];
  const [row] = await db
    .select({ sha: gitRefs.sha })
    .from(gitRefs)
    .where(
      and(
        eq(gitRefs.projectId, project.id),
        inArray(gitRefs.refName, candidates),
        isNull(gitRefs.deletedAt)
      )
    )
    .limit(1);
  return row?.sha ?? null;
}

export async function getTree(
  db: Database,
  storage: GitStorage,
  project: Project,
  ref: string,
  path: string
) {
  const sha = await resolveRefSha(db, project, ref);
  if (!sha) throw notFound("Ref not found");
  const cleanPath = validatePath(path);

  return storage.withRepository(project.artifactsRepoName, async (repo) => {
    const commit = await repo.readCommit(sha);
    if (!commit) throw notFound("Commit not found");
    let treeHash = commit.treeHash;
    let currentEntry: ArtifactsTreeEntry | null = null;

    if (cleanPath) {
      const parts = cleanPath.split("/");
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index]!;
        const entries = await repo.readTree(treeHash);
        if (!entries) throw notFound("Path not found");
        const entry = entries.find((candidate) => candidate.name === part);
        if (!entry) throw notFound("Path not found");
        if (index === parts.length - 1) {
          currentEntry = entry;
          if (entry.type !== "tree") throw notFound("Not a directory");
        } else {
          if (entry.type !== "tree") throw notFound("Path not found");
        }
        treeHash = entry.hash;
      }
    }

    const entries = await repo.readTree(treeHash);
    if (!entries) throw notFound("Tree not found");
    const sorted = [...entries].sort((a, b) => {
      if (a.type === "tree" && b.type !== "tree") return -1;
      if (a.type !== "tree" && b.type === "tree") return 1;
      return a.name.localeCompare(b.name);
    });
    const visible = sorted.slice(0, MAX_TREE_ENTRIES);

    return {
      ref,
      sha,
      path: cleanPath,
      truncated: sorted.length > MAX_TREE_ENTRIES,
      entries: visible.map((entry) => ({
        name: entry.name,
        path: cleanPath ? `${cleanPath}/${entry.name}` : entry.name,
        type: entry.type === "tree" ? "tree" : "file",
        mode: entry.mode,
        hash: entry.hash,
      })),
      commit: {
        hash: commit.hash,
        message: commit.message,
        authoredAt: new Date(commit.authoredAt * 1_000).toISOString(),
        author: commit.author,
      },
      entry: currentEntry,
    };
  });
}

const MIME_BY_EXTENSION: Record<string, string> = {
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  json: "application/json; charset=utf-8",
  yml: "text/yaml; charset=utf-8",
  yaml: "text/yaml; charset=utf-8",
  toml: "text/plain; charset=utf-8",
  ts: "text/typescript; charset=utf-8",
  tsx: "text/typescript; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  jsx: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  zip: "application/zip",
};

export function mimeForPath(path: string): string {
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

function isTextMime(mime: string): boolean {
  return (
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    mime.includes("yaml")
  );
}

export async function getBlob(
  db: Database,
  storage: GitStorage,
  project: Project,
  ref: string,
  path: string
) {
  const cleanPath = validatePath(path);
  if (!cleanPath) throw notFound("File not found");
  const sha = await resolveRefSha(db, project, ref);
  if (!sha) throw notFound("Ref not found");

  return storage.withRepository(project.artifactsRepoName, async (repo) => {
    const commit = await repo.readCommit(sha);
    if (!commit) throw notFound("Commit not found");
    const parts = cleanPath.split("/");
    let treeHash = commit.treeHash;
    let blobHash: string | null = null;
    let mode = "";

    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!;
      const entries = await repo.readTree(treeHash);
      if (!entries) throw notFound("Path not found");
      const entry = entries.find((candidate) => candidate.name === part);
      if (!entry) throw notFound("Path not found");
      if (index === parts.length - 1) {
        if (entry.type === "tree" || entry.type === "gitlink") {
          throw notFound("Not a file");
        }
        blobHash = entry.hash;
        mode = entry.mode;
      } else {
        if (entry.type !== "tree") throw notFound("Path not found");
        treeHash = entry.hash;
      }
    }

    if (!blobHash) throw notFound("File not found");
    const blob = await repo.readBlob(blobHash);
    if (!blob) throw notFound("File not found");
    if (blob.size > MAX_INLINE_FILE_BYTES) {
      throw tooLarge("File is too large to display inline");
    }
    const mime = mimeForPath(cleanPath);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const binary =
      !isTextMime(mime) ||
      bytes.subarray(0, Math.min(bytes.length, 8_192)).includes(0);
    return {
      ref,
      sha,
      commit: commit.hash,
      path: cleanPath,
      hash: blobHash,
      mode,
      size: blob.size,
      mime,
      binary,
      text: binary ? null : new TextDecoder().decode(bytes),
    };
  });
}

export async function getRawFile(
  db: Database,
  storage: GitStorage,
  project: Project,
  ref: string,
  path: string
) {
  const cleanPath = validatePath(path);
  if (!cleanPath) throw notFound("File not found");
  const sha = await resolveRefSha(db, project, ref);
  if (!sha) throw notFound("Ref not found");
  const blob = await storage.readFile(
    project.artifactsRepoName,
    sha,
    cleanPath
  );
  if (!blob) throw notFound("File not found");
  if (blob.size > MAX_RAW_FILE_BYTES) {
    throw tooLarge(
      "File is too large to download via the web interface. Clone the repository over Git instead."
    );
  }
  return {
    blob,
    filename: cleanPath.split("/").at(-1) || "download",
    size: blob.size,
    mime: mimeForPath(cleanPath),
  };
}

export async function getCommits(
  db: Database,
  storage: GitStorage,
  project: Project,
  ref: string,
  limit: number,
  offset: number
) {
  const value = validateRef(ref || project.defaultBranch);
  const safeLimit = Math.max(1, Math.min(limit, 100));
  const safeOffset = Math.max(0, Math.min(offset, 100_000));
  const commits = await storage.log(project.artifactsRepoName, {
    ref: value,
    limit: Math.min(MAX_LOG_COMMITS, safeLimit + 1),
    offset: safeOffset,
  });
  const hasMore = commits.length > safeLimit;
  const inputs = commits.slice(0, safeLimit).map(toCommitInput);
  await upsertCommits(db, project.id, inputs);
  return {
    ref: value,
    commits: inputs.map(commitView),
    hasMore,
  };
}

export async function getCommitDetail(
  db: Database,
  storage: GitStorage,
  project: Project,
  ref: string
) {
  const sha = SHA_RE.test(ref) ? ref : await resolveRefSha(db, project, ref);
  if (!sha) throw notFound("Commit not found");
  const commit = await storage.readCommit(project.artifactsRepoName, sha);
  if (!commit) throw notFound("Commit not found");
  const input = toCommitInput(commit);
  await upsertCommits(db, project.id, [input]);
  return {
    commit: commitView(input),
    ref,
  };
}

export async function getCommitDiff(
  db: Database,
  storage: GitStorage,
  project: Project,
  ref: string
) {
  const sha = SHA_RE.test(ref) ? ref : await resolveRefSha(db, project, ref);
  if (!sha) throw notFound("Commit not found");
  const commit = await storage.readCommit(project.artifactsRepoName, sha);
  if (!commit) throw notFound("Commit not found");
  const baseSha = commit.parents[0] ?? null;
  const changed = await listChangedFiles(
    storage,
    project,
    baseSha,
    commit.hash
  );
  return {
    baseSha,
    headSha: commit.hash,
    files: changed.files,
    truncated: changed.truncated,
  };
}

export async function getCommitFilePatch(
  db: Database,
  storage: GitStorage,
  project: Project,
  ref: string,
  path: string,
  oldPath?: string
) {
  const cleanPath = validatePath(path);
  if (!cleanPath) throw notFound("File not found");
  const cleanOldPath = oldPath ? validatePath(oldPath) : undefined;
  const sha = SHA_RE.test(ref) ? ref : await resolveRefSha(db, project, ref);
  if (!sha) throw notFound("Commit not found");
  const commit = await storage.readCommit(project.artifactsRepoName, sha);
  if (!commit) throw notFound("Commit not found");
  const baseSha = commit.parents[0] ?? null;
  const patch = await getFilePatch(
    storage,
    project,
    baseSha,
    commit.hash,
    cleanPath,
    cleanOldPath
  );
  return { patch };
}

export async function compareRefs(
  db: Database,
  storage: GitStorage,
  project: Project,
  baseRef: string,
  headRef: string
) {
  const cleanBase = validateRef(baseRef);
  const cleanHead = validateRef(headRef);
  const [baseSha, headSha] = await Promise.all([
    resolveRefSha(db, project, cleanBase),
    resolveRefSha(db, project, cleanHead),
  ]);
  if (!baseSha) throw notFound(`Base ref "${cleanBase}" not found`);
  if (!headSha) throw notFound(`Head ref "${cleanHead}" not found`);

  const mergeBase = await findMergeBase(storage, project, headSha, baseSha);
  const changed = await listChangedFiles(
    storage,
    project,
    mergeBase.sha,
    headSha
  );

  let commits: Array<{
    hash: string;
    message: string;
    author: { name: string; email: string };
    committedAt: string;
  }> = [];
  if (headSha !== baseSha && headSha !== mergeBase.sha) {
    const log = await storage.log(project.artifactsRepoName, {
      ref: headSha,
      limit: 100,
    });
    const baseIndex = log.findIndex((item) => item.hash === mergeBase.sha);
    const slice = baseIndex >= 0 ? log.slice(0, baseIndex) : log;
    commits = slice.map((item) => ({
      hash: item.hash,
      message: item.message,
      author: item.author,
      committedAt: new Date(item.committedAt * 1_000).toISOString(),
    }));
  }

  const [existingMr] = await db
    .select({
      iid: mergeRequests.iid,
      title: mergeRequests.title,
      state: mergeRequests.state,
      draft: mergeRequests.draft,
    })
    .from(mergeRequests)
    .where(
      and(
        eq(mergeRequests.projectId, project.id),
        eq(mergeRequests.sourceBranch, cleanHead),
        eq(mergeRequests.targetBranch, cleanBase),
        eq(mergeRequests.state, "opened")
      )
    )
    .orderBy(desc(mergeRequests.updatedAt))
    .limit(1);

  return {
    baseRef: cleanBase,
    headRef: cleanHead,
    baseSha,
    headSha,
    mergeBaseSha: mergeBase.sha,
    baseOutdated: !mergeBase.found,
    commits,
    files: changed.files,
    truncated: changed.truncated,
    existingMr: existingMr ?? null,
  };
}

export async function compareFilePatch(
  db: Database,
  storage: GitStorage,
  project: Project,
  baseRef: string,
  headRef: string,
  path: string,
  oldPath?: string
) {
  const cleanBase = validateRef(baseRef);
  const cleanHead = validateRef(headRef);
  const cleanPath = validatePath(path);
  if (!cleanPath) throw notFound("File not found");
  const cleanOldPath = oldPath ? validatePath(oldPath) : undefined;
  const [baseSha, headSha] = await Promise.all([
    resolveRefSha(db, project, cleanBase),
    resolveRefSha(db, project, cleanHead),
  ]);
  if (!baseSha) throw notFound(`Base ref "${cleanBase}" not found`);
  if (!headSha) throw notFound(`Head ref "${cleanHead}" not found`);

  const mergeBase = await findMergeBase(storage, project, headSha, baseSha);
  const patch = await getFilePatch(
    storage,
    project,
    mergeBase.sha,
    headSha,
    cleanPath,
    cleanOldPath
  );
  return { patch };
}

export async function getBranches(
  db: Database,
  project: Project,
  storage?: GitStorage
) {
  const refs = await db
    .select()
    .from(gitRefs)
    .where(
      and(
        eq(gitRefs.projectId, project.id),
        eq(gitRefs.refType, "branch"),
        isNull(gitRefs.deletedAt)
      )
    );
  if (refs.length === 0) return [];

  const uniqueShas = [...new Set(refs.map((ref) => ref.sha))];
  const cachedCommits: Array<typeof gitCommits.$inferSelect> = [];
  for (const chunk of chunkRows(uniqueShas, 50)) {
    const rows = await db
      .select()
      .from(gitCommits)
      .where(
        and(
          eq(gitCommits.projectId, project.id),
          inArray(gitCommits.sha, chunk)
        )
      );
    cachedCommits.push(...rows);
  }

  interface BranchCommitInfo {
    hash: string;
    message: string;
    author: { name: string; email: string };
    committedAt: string;
  }

  const bySha = new Map<string, BranchCommitInfo>(
    cachedCommits.map((commit) => [
      commit.sha,
      {
        hash: commit.sha,
        message: commit.message,
        author: { name: commit.authorName, email: commit.authorEmail },
        committedAt: commit.committedAt.toISOString(),
      },
    ])
  );

  if (storage) {
    const missingShas = uniqueShas.filter((sha) => !bySha.has(sha));
    if (missingShas.length > 0) {
      const fetchedInputs: CommitMetadataInput[] = [];
      await storage
        .withRepository(project.artifactsRepoName, async (repo) => {
          for (const sha of missingShas.slice(0, 50)) {
            const read = await repo.readCommit(sha).catch(() => null);
            if (!read) continue;
            const input = toCommitInput(read);
            fetchedInputs.push(input);
            bySha.set(sha, {
              hash: input.hash,
              message: input.message,
              author: input.author,
              committedAt: input.committedAt.toISOString(),
            });
          }
        })
        .catch(() => {});
      if (fetchedInputs.length > 0) {
        await upsertCommits(db, project.id, fetchedInputs).catch(() => {});
      }
    }
  }

  const authorEmails = [
    ...new Set(
      [...bySha.values()]
        .map((commit) => commit.author.email.trim().toLowerCase())
        .filter(Boolean)
    ),
  ];
  const userByEmail = new Map<
    string,
    {
      id: string;
      name: string;
      username: string | null;
      displayUsername: string | null;
      image: string | null;
    }
  >();
  for (const chunk of chunkRows(authorEmails, 50)) {
    const rows = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        username: user.username,
        displayUsername: user.displayUsername,
        image: user.image,
      })
      .from(user)
      .where(
        and(
          inArray(sql`lower(${user.email})`, chunk),
          sql`(exists (select 1 from project_members pm where pm.project_id = ${project.id} and pm.user_id = ${user.id}) or exists (select 1 from group_members gm where gm.group_id = ${project.groupId} and gm.user_id = ${user.id}))`
        )
      );
    for (const row of rows) {
      userByEmail.set(row.email.toLowerCase(), {
        id: row.id,
        name: row.name,
        username: row.username,
        displayUsername: row.displayUsername,
        image: row.image,
      });
    }
  }

  const branchNames = refs.map((ref) =>
    ref.refName.replace(/^refs\/heads\//, "")
  );
  const mrByBranch = new Map<
    string,
    {
      iid: number;
      title: string;
      state: "opened" | "merged" | "closed";
      draft: boolean;
    }
  >();
  for (const chunk of chunkRows(branchNames, 50)) {
    const rows = await db
      .select({
        sourceBranch: mergeRequests.sourceBranch,
        iid: mergeRequests.iid,
        title: mergeRequests.title,
        state: mergeRequests.state,
        draft: mergeRequests.draft,
      })
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.projectId, project.id),
          inArray(mergeRequests.sourceBranch, chunk),
          inArray(mergeRequests.state, ["opened", "merged"])
        )
      )
      .orderBy(desc(mergeRequests.updatedAt));
    for (const row of rows) {
      const existing = mrByBranch.get(row.sourceBranch);
      if (
        !existing ||
        (existing.state !== "opened" && row.state === "opened")
      ) {
        mrByBranch.set(row.sourceBranch, {
          iid: row.iid,
          title: row.title,
          state: row.state,
          draft: row.draft,
        });
      }
    }
  }

  return refs
    .map((ref) => {
      const name = ref.refName.replace(/^refs\/heads\//, "");
      const commit = bySha.get(ref.sha) ?? null;
      const owner = commit?.author.email
        ? (userByEmail.get(commit.author.email.trim().toLowerCase()) ?? null)
        : null;
      return {
        name,
        sha: ref.sha,
        isDefault: name === project.defaultBranch,
        updatedAt: ref.updatedAt.toISOString(),
        commit,
        owner,
        mergeRequest: mrByBranch.get(name) ?? null,
      };
    })
    .sort((a, b) => {
      if (a.name === project.defaultBranch) return -1;
      if (b.name === project.defaultBranch) return 1;
      return a.name.localeCompare(b.name);
    });
}

export async function createBranch(
  db: Database,
  storage: GitStorage,
  project: Project,
  input: { name: string; fromRef?: string; actorId: string }
) {
  const branchName = validateRef(input.name);
  if (
    branchName === "HEAD" ||
    branchName.startsWith("refs/") ||
    branchName.startsWith(".")
  ) {
    throw badRequest("Invalid branch name");
  }

  const refName = `refs/heads/${branchName}`;
  const [existing] = await db
    .select({ id: gitRefs.id, deletedAt: gitRefs.deletedAt })
    .from(gitRefs)
    .where(and(eq(gitRefs.projectId, project.id), eq(gitRefs.refName, refName)))
    .limit(1);
  if (existing && !existing.deletedAt) {
    throw conflict(`Branch "${branchName}" already exists`);
  }

  const sourceRef = input.fromRef?.trim() || project.defaultBranch;
  const sha = await resolveRefSha(db, project, sourceRef);
  if (!sha) throw notFound(`Source ref "${sourceRef}" not found`);

  await storage.createRef(project.artifactsRepoName, refName, sha);

  const now = new Date();
  await db
    .insert(gitRefs)
    .values({
      projectId: project.id,
      refName,
      refType: "branch",
      sha,
      lastEventAt: now,
      deletedAt: null,
    })
    .onConflictDoUpdate({
      target: [gitRefs.projectId, gitRefs.refName],
      set: {
        sha,
        deletedAt: null,
        lastEventAt: now,
        updatedAt: now,
      },
    });
  await db
    .update(projects)
    .set({ lastSyncedAt: now, updatedAt: now })
    .where(eq(projects.id, project.id));

  await recordEvent(db, {
    projectId: project.id,
    groupId: project.groupId,
    actorId: input.actorId,
    action: "branch.created",
    targetType: "ref",
    targetId: refName,
    metadata: { branch: branchName, from: sourceRef, sha },
  });

  const branches = await getBranches(db, project, storage);
  const created = branches.find((branch) => branch.name === branchName);
  return (
    created ?? {
      name: branchName,
      sha,
      isDefault: branchName === project.defaultBranch,
      updatedAt: now.toISOString(),
      commit: null,
      owner: null,
      mergeRequest: null,
    }
  );
}

export async function deleteBranch(
  db: Database,
  storage: GitStorage,
  project: Project,
  input: { name: string; actorId: string; ipAddress?: string }
): Promise<void> {
  const branchName = validateRef(input.name);
  if (branchName === project.defaultBranch) {
    throw conflict(
      "Cannot delete the default branch. Change the default branch in settings first."
    );
  }
  const refName = `refs/heads/${branchName}`;
  const [existing] = await db
    .select()
    .from(gitRefs)
    .where(
      and(
        eq(gitRefs.projectId, project.id),
        eq(gitRefs.refName, refName),
        isNull(gitRefs.deletedAt)
      )
    )
    .limit(1);
  if (!existing) throw notFound(`Branch "${branchName}" not found`);

  await storage.deleteRef(project.artifactsRepoName, refName, existing.sha);

  const now = new Date();
  await db
    .update(gitRefs)
    .set({ deletedAt: now, lastEventAt: now, updatedAt: now })
    .where(eq(gitRefs.id, existing.id));
  await db
    .update(projects)
    .set({ lastSyncedAt: now, updatedAt: now })
    .where(eq(projects.id, project.id));

  await recordEvent(db, {
    projectId: project.id,
    groupId: project.groupId,
    actorId: input.actorId,
    action: "branch.deleted",
    targetType: "ref",
    targetId: refName,
    metadata: { branch: branchName, sha: existing.sha },
  });
  await recordAudit(db, {
    actorId: input.actorId,
    projectId: project.id,
    action: "branch.deleted",
    detail: { branch: branchName, sha: existing.sha },
    ipAddress: input.ipAddress,
  });
}

export async function getTags(
  db: Database,
  storage: GitStorage,
  project: Project
) {
  const refs = await db
    .select()
    .from(gitRefs)
    .where(
      and(
        eq(gitRefs.projectId, project.id),
        eq(gitRefs.refType, "tag"),
        isNull(gitRefs.deletedAt)
      )
    );
  if (refs.length === 0) return [];
  const uniqueShas = [...new Set(refs.map((ref) => ref.sha))];
  const commits: Array<typeof gitCommits.$inferSelect> = [];
  for (const chunk of chunkRows(uniqueShas, 50)) {
    const rows = await db
      .select()
      .from(gitCommits)
      .where(
        and(
          eq(gitCommits.projectId, project.id),
          inArray(gitCommits.sha, chunk)
        )
      );
    commits.push(...rows);
  }
  interface TagCommit {
    sha: string;
    message: string;
    authorName: string;
    authorEmail: string;
    committedAt: Date;
  }
  const bySha = new Map<string, TagCommit>(
    commits.map((commit) => [
      commit.sha,
      {
        sha: commit.sha,
        message: commit.message,
        authorName: commit.authorName,
        authorEmail: commit.authorEmail,
        committedAt: commit.committedAt,
      },
    ])
  );

  // Annotated tags point at a tag object, not a commit. Peel lazily by
  // asking storage for the tag's log, which resolves to the tagged commit.
  const uncachedTags = refs.filter((ref) => !bySha.has(ref.sha));
  if (uncachedTags.length > 0) {
    const peeledInputs: CommitMetadataInput[] = [];
    await storage.withRepository(project.artifactsRepoName, async (repo) => {
      for (const ref of uncachedTags.slice(0, 50)) {
        const name = ref.refName.replace(/^refs\/tags\//, "");
        const [peeled] = await repo.log({ ref: name, limit: 1 });
        if (!peeled) continue;
        const input = toCommitInput(peeled);
        peeledInputs.push(input);
        bySha.set(ref.sha, {
          sha: input.hash,
          message: input.message,
          authorName: input.author.name,
          authorEmail: input.author.email,
          committedAt: input.committedAt,
        });
      }
    });
    if (peeledInputs.length > 0) {
      await upsertCommits(db, project.id, peeledInputs);
    }
  }

  const tags = refs.map((ref) => {
    const name = ref.refName.replace(/^refs\/tags\//, "");
    const commit = bySha.get(ref.sha) ?? null;
    return {
      name,
      sha: commit ? commit.sha : ref.sha,
      updatedAt: ref.updatedAt.toISOString(),
      commit: commit
        ? {
            hash: commit.sha,
            message: commit.message,
            author: { name: commit.authorName, email: commit.authorEmail },
            committedAt: commit.committedAt.toISOString(),
          }
        : null,
    };
  });

  return tags.sort((a, b) => {
    const aTime = a.commit ? Date.parse(a.commit.committedAt) : 0;
    const bTime = b.commit ? Date.parse(b.commit.committedAt) : 0;
    if (aTime !== bTime) return bTime - aTime;
    return b.name.localeCompare(a.name);
  });
}

export async function getReadme(
  storage: GitStorage,
  project: Project
): Promise<{ path: string; content: string } | null> {
  return storage.withRepository(project.artifactsRepoName, async (repo) => {
    for (const name of ["README.md", "readme.md", "README", "README.txt"]) {
      const blob = await repo.readFile({
        ref: project.defaultBranch,
        path: name,
      });
      if (!blob) continue;
      if (blob.size > 512 * 1_024) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes.subarray(0, Math.min(bytes.length, 8_192)).includes(0)) {
        continue;
      }
      return { path: name, content: new TextDecoder().decode(bytes) };
    }
    return null;
  });
}

/**
 * Manual/lazy reconciliation. List refs over the Git protocol, cache commits,
 * and detect merges for changed target branches.
 */
export async function refreshRepositoryRefs(
  db: Database,
  storage: GitStorage,
  project: Project
): Promise<{ branches: number; tags: number; changed: number }> {
  if (project.provisioningState !== "ready") {
    throw conflict("Repository is not ready");
  }
  const holder = crypto.randomUUID();
  const acquired = await acquireSyncLease(
    db,
    project.id,
    holder,
    SYNC_LEASE_SECONDS
  );
  if (!acquired) throw conflict("A repository sync is already running");

  try {
    const previous = await db
      .select()
      .from(gitRefs)
      .where(eq(gitRefs.projectId, project.id));
    const previousByRef = new Map(previous.map((ref) => [ref.refName, ref]));
    const refs = await storage.listRefs(project.artifactsRepoName);
    const seen = new Set<string>();
    let branches = 0;
    let tags = 0;
    let changed = 0;
    let defaultBranch = project.defaultBranch;
    const hadBranches = previous.some(
      (ref) => ref.refType === "branch" && !ref.deletedAt
    );
    const branchNames = refs
      .filter((ref) => ref.ref.startsWith("refs/heads/"))
      .map((ref) => ref.ref.replace(/^refs\/heads\//, ""));
    if (!hadBranches && branchNames.length > 0) {
      defaultBranch = branchNames.includes(project.defaultBranch)
        ? project.defaultBranch
        : branchNames[0]!;
    }

    for (const ref of refs) {
      const isBranch = ref.ref.startsWith("refs/heads/");
      const isTag = ref.ref.startsWith("refs/tags/");
      if (!isBranch && !isTag) continue;
      seen.add(ref.ref);
      if (isBranch) branches += 1;
      if (isTag) tags += 1;
      const old = previousByRef.get(ref.ref);
      if (!old || old.sha !== ref.oid) changed += 1;

      await db
        .insert(gitRefs)
        .values({
          projectId: project.id,
          refName: ref.ref,
          refType: isBranch ? "branch" : "tag",
          sha: ref.oid,
          deletedAt: null,
          lastEventAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [gitRefs.projectId, gitRefs.refName],
          set: {
            sha: ref.oid,
            deletedAt: null,
            lastEventAt: new Date(),
            updatedAt: new Date(),
          },
        });

      if (isBranch && (!old || old.sha !== ref.oid)) {
        const branchName = ref.ref.replace(/^refs\/heads\//, "");
        const commits = await storage.log(project.artifactsRepoName, {
          ref: branchName,
          limit: 50,
        });
        const inputs = commits.map(toCommitInput);
        await upsertCommits(db, project.id, inputs);
        await updateOpenMrsForSourcePush(db, project.id, branchName, ref.oid);
        if (old?.sha) {
          await detectMergesForTargetPush(
            db,
            storage,
            project,
            branchName,
            old.sha,
            ref.oid,
            inputs.map((commit) => ({
              hash: commit.hash,
              message: commit.message,
              parents: commit.parents,
            }))
          );
        }
      }
    }

    for (const old of previous) {
      if (!seen.has(old.refName) && !old.deletedAt) {
        await db
          .update(gitRefs)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(eq(gitRefs.id, old.id));
      }
    }

    const nextDefault =
      branches > 0 && !hadBranches ? defaultBranch : project.defaultBranch;
    await db
      .update(projects)
      .set({
        defaultBranch: nextDefault,
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, project.id));

    return { branches, tags, changed };
  } finally {
    await releaseSyncLease(db, project.id, holder);
  }
}
