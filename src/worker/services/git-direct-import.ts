import { GIT_HTTP_MAX_BODY_BYTES, type GitProvider } from "@shared/constants";
import type { CreatedRepository, GitStorage } from "@worker/artifacts";
import { conflict } from "@worker/lib/errors";
import { providerGitAuthorization } from "./git-providers";

const ZERO_SHA = "0".repeat(40);
const SHA_RE = /^[0-9a-f]{40}$/;
const PKT_HEX_RE = /^[0-9a-fA-F]{4}$/;
const PACK_MAGIC = new Uint8Array([0x50, 0x41, 0x43, 0x4b]); // "PACK"
const FLUSH_PKT = new Uint8Array([0x30, 0x30, 0x30, 0x30]); // "0000"
const INFO_REFS_TIMEOUT_MS = 30_000;
const TRANSFER_TIMEOUT_MS = 5 * 60_000;
const MAX_INFO_REFS_BYTES = 8 * 1_024 * 1_024;
const MAX_RECEIVE_STATUS_BYTES = 1 * 1_024 * 1_024;
const MAX_DISCOVERED_REFS = 10_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type StreamingRequestInit = RequestInit & { duplex?: "half" };

export interface GitRefEntry {
  name: string;
  sha: string;
}

export interface DiscoveredRefs {
  refs: GitRefEntry[];
  capabilities: Set<string>;
  headTarget: string | null;
}

export interface DirectImportInput {
  repoName: string;
  provider: GitProvider;
  remoteUrl: string;
  token: string;
  defaultBranch: string;
  branch?: string;
  description: string;
  maxPackBytes?: number;
}

export interface DirectImportResult {
  created: CreatedRepository;
  defaultBranch: string;
  importedRefs: number;
}

type PktLine =
  | { type: "flush" | "delim" | "response-end" }
  | { type: "data"; bytes: Uint8Array };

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

export function encodePktLine(payload: string | Uint8Array): Uint8Array {
  const bytes = typeof payload === "string" ? encoder.encode(payload) : payload;
  const length = bytes.byteLength + 4;
  if (length > 0xffff) {
    throw new Error("Git pkt-line exceeds maximum frame length");
  }
  const header = length.toString(16).padStart(4, "0");
  const out = new Uint8Array(length);
  for (let i = 0; i < 4; i += 1) {
    out[i] = header.charCodeAt(i);
  }
  out.set(bytes, 4);
  return out;
}

export function parsePktLines(bytes: Uint8Array): PktLine[] {
  const lines: PktLine[] = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    if (offset + 4 > bytes.byteLength) {
      throw conflict("Git remote returned a truncated protocol frame");
    }
    const hex = decoder.decode(bytes.subarray(offset, offset + 4));
    if (!PKT_HEX_RE.test(hex)) {
      throw conflict("Git remote returned an invalid protocol frame");
    }
    offset += 4;
    const length = Number.parseInt(hex, 16);
    if (length === 0) {
      lines.push({ type: "flush" });
      continue;
    }
    if (length === 1) {
      lines.push({ type: "delim" });
      continue;
    }
    if (length === 2) {
      lines.push({ type: "response-end" });
      continue;
    }
    if (length < 4) {
      throw conflict("Git remote returned an invalid packet length");
    }
    const payloadLen = length - 4;
    if (offset + payloadLen > bytes.byteLength) {
      throw conflict("Git remote returned a truncated packet payload");
    }
    lines.push({
      type: "data",
      bytes: bytes.subarray(offset, offset + payloadLen),
    });
    offset += payloadLen;
  }
  return lines;
}

function isValidImportedRefName(name: string): boolean {
  let shortName: string;
  if (name.startsWith("refs/heads/")) {
    shortName = name.slice("refs/heads/".length);
  } else if (name.startsWith("refs/tags/")) {
    shortName = name.slice("refs/tags/".length);
  } else {
    return false;
  }
  if (shortName.length === 0 || shortName.length > 255) return false;
  if (
    shortName.startsWith("-") ||
    shortName.startsWith("/") ||
    shortName.endsWith("/") ||
    shortName.startsWith(".") ||
    shortName.endsWith(".") ||
    shortName.endsWith(".lock") ||
    shortName.includes("..") ||
    shortName.includes("//") ||
    shortName.includes("@{") ||
    shortName.includes("\\") ||
    // oxlint-disable-next-line no-control-regex -- Git ref validation
    /[\u0000-\u001f\u007f\s~^:?*[\]\\]/.test(shortName)
  ) {
    return false;
  }
  return true;
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
  tooLargeMessage: string
): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength)) {
    const parsed = Number.parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw conflict(tooLargeMessage);
    }
  }
  if (!response.body) {
    return new Uint8Array(0);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw conflict(tooLargeMessage);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatBytes(chunks);
}

export function parseInfoRefs(
  bytes: Uint8Array,
  expectedService: "git-upload-pack" | "git-receive-pack"
): DiscoveredRefs {
  const lines = parsePktLines(bytes);
  let index = 0;
  if (lines[0]?.type === "data") {
    const first = decoder.decode(lines[0].bytes).trim();
    if (first.startsWith("# service=")) {
      if (first !== `# service=${expectedService}`) {
        throw conflict("Git remote returned an unexpected service header");
      }
      index = 1;
      if (lines[index]?.type === "flush") {
        index += 1;
      }
    }
  }

  const refs: GitRefEntry[] = [];
  const capabilities = new Set<string>();
  let headTarget: string | null = null;
  let parsedCapabilities = false;

  for (; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.type === "flush") break;
    if (line.type !== "data") continue;

    let refBytes = line.bytes;
    const nulIndex = line.bytes.indexOf(0);
    if (!parsedCapabilities && nulIndex !== -1) {
      refBytes = line.bytes.subarray(0, nulIndex);
      const capsText = decoder
        .decode(line.bytes.subarray(nulIndex + 1))
        .replace(/\r?\n$/, "");
      for (const token of capsText.split(" ")) {
        if (!token) continue;
        capabilities.add(token);
        const eqIndex = token.indexOf("=");
        if (eqIndex > 0) {
          capabilities.add(token.slice(0, eqIndex));
        }
        if (token.startsWith("symref=HEAD:")) {
          const candidate = token.slice("symref=HEAD:".length);
          if (isValidImportedRefName(candidate)) {
            headTarget = candidate;
          }
        }
      }
      parsedCapabilities = true;
    } else if (nulIndex !== -1) {
      throw conflict("Git remote returned malformed ref advertisement");
    }

    const refLine = decoder.decode(refBytes).replace(/\r?\n$/, "");
    const spaceIndex = refLine.indexOf(" ");
    if (spaceIndex <= 0) continue;
    const sha = refLine.slice(0, spaceIndex);
    const name = refLine.slice(spaceIndex + 1);
    if (sha === ZERO_SHA || name === "capabilities^{}") continue;
    if (!SHA_RE.test(sha) || name.endsWith("^{}")) continue;
    if (isValidImportedRefName(name)) {
      if (refs.length >= MAX_DISCOVERED_REFS) {
        throw conflict(
          "Source repository advertises too many refs to import directly"
        );
      }
      refs.push({ name, sha });
    }
  }

  return { refs, capabilities, headTarget };
}

export function selectImportRefs(
  discovered: DiscoveredRefs,
  requestedBranch: string | undefined,
  fallbackDefaultBranch: string
): { refs: GitRefEntry[]; defaultBranch: string } {
  const branch = requestedBranch?.trim();
  if (branch) {
    const targetRef = `refs/heads/${branch}`;
    const match = discovered.refs.find((ref) => ref.name === targetRef);
    if (!match) {
      throw conflict(
        `Branch "${branch}" was not found in the source repository`
      );
    }
    return { refs: [match], defaultBranch: branch };
  }

  let defaultBranch = fallbackDefaultBranch || "main";
  if (
    discovered.headTarget?.startsWith("refs/heads/") &&
    discovered.refs.some((ref) => ref.name === discovered.headTarget)
  ) {
    defaultBranch = discovered.headTarget.slice("refs/heads/".length);
  } else if (
    !discovered.refs.some((ref) => ref.name === `refs/heads/${defaultBranch}`)
  ) {
    const firstBranch = discovered.refs.find((ref) =>
      ref.name.startsWith("refs/heads/")
    );
    if (firstBranch) {
      defaultBranch = firstBranch.name.slice("refs/heads/".length);
    }
  }

  return { refs: discovered.refs, defaultBranch };
}

export function buildUploadPackRequest(
  wants: string[],
  upstreamCapabilities: ReadonlySet<string>,
  targetCapabilities: ReadonlySet<string>
): { body: Uint8Array<ArrayBuffer>; useSideBand: boolean } {
  const requestedCaps: string[] = [];
  let useSideBand = false;
  if (upstreamCapabilities.has("side-band-64k")) {
    requestedCaps.push("side-band-64k");
    useSideBand = true;
  } else if (upstreamCapabilities.has("side-band")) {
    requestedCaps.push("side-band");
    useSideBand = true;
  }
  if (upstreamCapabilities.has("no-progress")) {
    requestedCaps.push("no-progress");
  }
  if (
    upstreamCapabilities.has("ofs-delta") &&
    targetCapabilities.has("ofs-delta")
  ) {
    requestedCaps.push("ofs-delta");
  }

  const parts: Uint8Array[] = [];
  wants.forEach((sha, index) => {
    const line =
      index === 0 && requestedCaps.length > 0
        ? `want ${sha} ${requestedCaps.join(" ")}\n`
        : `want ${sha}\n`;
    parts.push(encodePktLine(line));
  });
  parts.push(FLUSH_PKT);
  parts.push(encodePktLine("done\n"));
  return { body: concatBytes(parts), useSideBand };
}

export function buildReceivePackHeader(
  refs: GitRefEntry[],
  targetCapabilities: ReadonlySet<string>
): { header: Uint8Array; expectReportStatus: boolean } {
  const clientCaps: string[] = [];
  const expectReportStatus = targetCapabilities.has("report-status");
  if (expectReportStatus) {
    clientCaps.push("report-status");
  }

  const parts: Uint8Array[] = [];
  refs.forEach((ref, index) => {
    const suffix =
      index === 0 && clientCaps.length > 0 ? `\0${clientCaps.join(" ")}` : "";
    parts.push(encodePktLine(`${ZERO_SHA} ${ref.sha} ${ref.name}${suffix}\n`));
  });
  parts.push(FLUSH_PKT);
  return { header: concatBytes(parts), expectReportStatus };
}

export function parseReceivePackStatus(
  bytes: Uint8Array,
  expectReportStatus: boolean
): void {
  if (!expectReportStatus && bytes.byteLength === 0) return;

  const lines = parsePktLines(bytes);
  let sawUnpackOk = false;
  const rejected: string[] = [];

  for (const line of lines) {
    if (line.type !== "data") continue;
    const text = decoder.decode(line.bytes).replace(/\r?\n$/, "");
    if (text.startsWith("unpack ")) {
      const status = text.slice("unpack ".length).trim();
      if (status === "ok") {
        sawUnpackOk = true;
      } else {
        throw conflict(`Artifacts could not unpack the repository: ${status}`);
      }
    } else if (text.startsWith("ng ")) {
      rejected.push(text.slice(3).trim());
    } else if (text.startsWith("ERR ")) {
      throw conflict(
        text.slice(4).trim() || "Artifacts rejected the repository import"
      );
    }
  }

  if (rejected.length > 0) {
    throw conflict(
      `Artifacts rejected imported refs: ${rejected.slice(0, 3).join("; ")}`
    );
  }
  if (expectReportStatus && !sawUnpackOk) {
    throw conflict("Artifacts did not confirm the repository import");
  }
}

type DemuxPhase =
  | "control-header"
  | "control-body"
  | "pkt-header"
  | "pkt-band"
  | "pkt-body"
  | "raw"
  | "done";

export class UploadPackReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private phase: DemuxPhase = "control-header";
  private readonly headerBytes = new Uint8Array(4);
  private headerPos = 0;
  private controlRemaining = 0;
  private controlChunks: Uint8Array[] = [];
  private pktRemaining = 0;
  private band = 0;
  private hasSidebandError = false;
  private sidebandErrorBytes: Uint8Array[] = [];
  private sidebandErrorLen = 0;
  private packBytes = 0;
  private readonly packMagic = new Uint8Array(4);
  private packMagicLen = 0;
  private eof = false;

  constructor(
    body: ReadableStream<Uint8Array>,
    private readonly useSideBand: boolean,
    private readonly maxPackBytes: number
  ) {
    this.reader = body.getReader();
  }

  get finished(): boolean {
    return this.eof || this.phase === "done";
  }

  async readInitialChunk(): Promise<Uint8Array> {
    const initial: Uint8Array[] = [];
    let length = 0;
    while (length < 4) {
      const chunk = await this.nextChunk();
      if (!chunk) break;
      initial.push(chunk);
      length += chunk.byteLength;
    }
    if (length < 4) {
      throw conflict("The Git provider did not return a valid Git packfile");
    }
    return concatBytes(initial);
  }

  async nextChunk(): Promise<Uint8Array | null> {
    while (true) {
      if (this.phase === "done") {
        this.validatePackEnd();
        return null;
      }
      const { done, value } = await this.reader.read();
      if (done) {
        this.eof = true;
        this.validateStreamEnd();
        return null;
      }
      if (!value || value.byteLength === 0) continue;
      const chunks = this.processChunk(value);
      if (chunks.length > 0) {
        return concatBytes(chunks);
      }
    }
  }

  async cancel(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }

  private processChunk(chunk: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    let offset = 0;

    while (offset < chunk.byteLength && this.phase !== "done") {
      if (this.phase === "raw") {
        const slice = chunk.slice(offset);
        offset = chunk.byteLength;
        this.recordPackSlice(slice, out);
        continue;
      }

      if (this.phase === "control-header" || this.phase === "pkt-header") {
        const need = 4 - this.headerPos;
        const take = Math.min(need, chunk.byteLength - offset);
        this.headerBytes.set(
          chunk.subarray(offset, offset + take),
          this.headerPos
        );
        this.headerPos += take;
        offset += take;
        if (this.headerPos < 4) break;

        const hex = decoder.decode(this.headerBytes);
        this.headerPos = 0;
        if (!PKT_HEX_RE.test(hex)) {
          throw conflict("Git provider returned an invalid Git protocol frame");
        }
        const length = Number.parseInt(hex, 16);
        if (length === 0) {
          if (this.phase === "control-header") {
            throw conflict(
              "Git provider ended negotiation without sending repository data"
            );
          }
          this.phase = "done";
          this.validatePackEnd();
          break;
        }
        if (length < 4) {
          throw conflict("Git provider returned an invalid Git packet length");
        }
        const payloadLen = length - 4;
        if (this.phase === "control-header") {
          if (payloadLen > 4096) {
            throw conflict("Git provider returned an oversized control packet");
          }
          this.controlRemaining = payloadLen;
          this.controlChunks = [];
          if (payloadLen > 0) {
            this.phase = "control-body";
          }
        } else if (payloadLen > 0) {
          this.pktRemaining = payloadLen;
          this.phase = "pkt-band";
        }
        continue;
      }

      if (this.phase === "control-body") {
        const take = Math.min(this.controlRemaining, chunk.byteLength - offset);
        this.controlChunks.push(chunk.slice(offset, offset + take));
        this.controlRemaining -= take;
        offset += take;
        if (this.controlRemaining > 0) break;

        const line = decoder
          .decode(concatBytes(this.controlChunks))
          .replace(/\r?\n$/, "");
        this.controlChunks = [];
        if (line.startsWith("ERR ")) {
          throw conflict(
            line.slice(4).trim() || "Git provider rejected the repository fetch"
          );
        }
        if (line === "NAK") {
          this.phase = this.useSideBand ? "pkt-header" : "raw";
        } else if (line.startsWith("ACK ") || line.startsWith("shallow ")) {
          this.phase = "control-header";
        } else {
          throw conflict(
            `Unexpected Git provider response: ${line.slice(0, 120)}`
          );
        }
        continue;
      }

      if (this.phase === "pkt-band") {
        this.band = chunk[offset]!;
        offset += 1;
        this.pktRemaining -= 1;
        if (this.band !== 1 && this.band !== 2 && this.band !== 3) {
          throw conflict("Git provider sent an unknown side-band channel");
        }
        if (this.band === 3) {
          this.hasSidebandError = true;
        }
        if (this.pktRemaining === 0) {
          if (this.hasSidebandError) this.throwSidebandError();
          this.phase = "pkt-header";
        } else {
          this.phase = "pkt-body";
        }
        continue;
      }

      if (this.phase === "pkt-body") {
        const take = Math.min(this.pktRemaining, chunk.byteLength - offset);
        const slice = chunk.subarray(offset, offset + take);
        offset += take;
        this.pktRemaining -= take;
        if (this.band === 1) {
          this.recordPackSlice(slice.slice(), out);
        } else if (this.band === 3) {
          const room = Math.max(0, 512 - this.sidebandErrorLen);
          if (room > 0) {
            const part = slice.slice(0, room);
            this.sidebandErrorBytes.push(part);
            this.sidebandErrorLen += part.byteLength;
          }
        }
        if (this.pktRemaining === 0) {
          if (this.hasSidebandError) this.throwSidebandError();
          this.phase = "pkt-header";
        }
      }
    }

    return out;
  }

  private recordPackSlice(slice: Uint8Array, out: Uint8Array[]): void {
    if (slice.byteLength === 0) return;
    this.packBytes += slice.byteLength;
    if (this.packBytes > this.maxPackBytes) {
      throw conflict(
        "This private repository exceeds the 64 MiB direct-import limit. Deploy on a public HTTPS hostname for shallow proxy imports, or import a single branch."
      );
    }
    if (this.packMagicLen < 4) {
      const need = 4 - this.packMagicLen;
      const take = Math.min(need, slice.byteLength);
      this.packMagic.set(slice.subarray(0, take), this.packMagicLen);
      this.packMagicLen += take;
      if (this.packMagicLen === 4) {
        for (let i = 0; i < 4; i += 1) {
          if (this.packMagic[i] !== PACK_MAGIC[i]) {
            throw conflict(
              "The Git provider did not return a valid Git packfile"
            );
          }
        }
      }
    }
    out.push(slice);
  }

  private throwSidebandError(): never {
    const message = decoder.decode(concatBytes(this.sidebandErrorBytes)).trim();
    throw conflict(message || "Git provider aborted the repository transfer");
  }

  private validateStreamEnd(): void {
    if (this.hasSidebandError) {
      this.throwSidebandError();
    }
    if (this.phase === "control-header" || this.phase === "control-body") {
      throw conflict(
        "Git provider closed the connection before sending repository data"
      );
    }
    if (
      this.useSideBand &&
      (this.phase === "pkt-band" ||
        this.phase === "pkt-body" ||
        (this.phase === "pkt-header" && this.headerPos > 0))
    ) {
      throw conflict(
        "Git provider closed the connection before the transfer completed"
      );
    }
    this.validatePackEnd();
  }

  private validatePackEnd(): void {
    if (this.packBytes < 12 || this.packMagicLen < 4) {
      throw conflict("The Git provider did not return a valid Git packfile");
    }
    for (let i = 0; i < 4; i += 1) {
      if (this.packMagic[i] !== PACK_MAGIC[i]) {
        throw conflict("The Git provider did not return a valid Git packfile");
      }
    }
  }
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

function throwUpstreamStatusError(status: number): never {
  if (status === 401 || status === 403) {
    throw conflict(
      "The provider denied access to this repository. Check your token permissions."
    );
  }
  if (status === 404) {
    throw conflict(
      "The provider repository was not found or is not accessible"
    );
  }
  throw conflict(`The Git provider request failed (${status})`);
}

async function discoverRefs(
  remoteUrl: string,
  authorization: string,
  service: "git-upload-pack" | "git-receive-pack",
  label: "provider" | "artifacts"
): Promise<DiscoveredRefs> {
  const url = `${stripTrailingSlashes(remoteUrl)}/info/refs?service=${service}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: authorization,
        Accept: `application/x-${service}-advertisement`,
        "User-Agent": "cloudflare-git",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(INFO_REFS_TIMEOUT_MS),
    });
  } catch {
    throw conflict(
      label === "provider"
        ? "The Git provider could not be reached"
        : "Cloudflare Artifacts could not be reached"
    );
  }
  if (response.status >= 300 && response.status < 400) {
    throw conflict(
      label === "provider"
        ? "Git provider returned an unexpected redirect"
        : "Cloudflare Artifacts returned an unexpected redirect"
    );
  }
  if (!response.ok) {
    if (label === "provider") {
      throwUpstreamStatusError(response.status);
    }
    throw conflict(
      `Cloudflare Artifacts rejected the import setup (${response.status})`
    );
  }
  const bytes = await readBoundedBytes(
    response,
    MAX_INFO_REFS_BYTES,
    "Source repository ref advertisement is too large to import directly"
  );
  return parseInfoRefs(bytes, service);
}

/**
 * Copies a private Git repository directly from the upstream provider into a
 * newly created Artifacts repository over Git Smart HTTP v1. This works from
 * any origin (including localhost) without requiring a public HTTPS callback.
 */
export async function directImportPrivateRepository(
  storage: GitStorage,
  input: DirectImportInput
): Promise<DirectImportResult> {
  const upstreamAuth = providerGitAuthorization(input.provider, input.token);
  const upstreamInfo = await discoverRefs(
    input.remoteUrl,
    upstreamAuth,
    "git-upload-pack",
    "provider"
  );
  const selected = selectImportRefs(
    upstreamInfo,
    input.branch,
    input.defaultBranch
  );

  const created = await storage.createRepository(input.repoName, {
    description: input.description,
    setDefaultBranch: selected.defaultBranch,
  });

  try {
    if (selected.refs.length === 0) {
      return {
        created,
        defaultBranch: selected.defaultBranch,
        importedRefs: 0,
      };
    }

    const artifactsAuth = `Bearer ${created.token}`;
    const targetInfo = await discoverRefs(
      created.remote,
      artifactsAuth,
      "git-receive-pack",
      "artifacts"
    );

    const wants = [...new Set(selected.refs.map((ref) => ref.sha))];
    const uploadRequest = buildUploadPackRequest(
      wants,
      upstreamInfo.capabilities,
      targetInfo.capabilities
    );

    const uploadUrl = `${stripTrailingSlashes(input.remoteUrl)}/git-upload-pack`;
    let uploadResponse: Response;
    try {
      uploadResponse = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          Authorization: upstreamAuth,
          "Content-Type": "application/x-git-upload-pack-request",
          Accept: "application/x-git-upload-pack-result",
          "User-Agent": "cloudflare-git",
        },
        body: uploadRequest.body,
        redirect: "manual",
        signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
      });
    } catch {
      throw conflict("The Git provider could not be reached");
    }
    if (uploadResponse.status >= 300 && uploadResponse.status < 400) {
      throw conflict("Git provider returned an unexpected redirect");
    }
    if (!uploadResponse.ok) {
      throwUpstreamStatusError(uploadResponse.status);
    }
    if (!uploadResponse.body) {
      throw conflict("The Git provider returned an empty response");
    }

    const maxPackBytes = input.maxPackBytes ?? GIT_HTTP_MAX_BODY_BYTES;
    const packReader = new UploadPackReader(
      uploadResponse.body,
      uploadRequest.useSideBand,
      maxPackBytes
    );

    try {
      const initialPack = await packReader.readInitialChunk();
      const { header: receiveHeader, expectReportStatus } =
        buildReceivePackHeader(selected.refs, targetInfo.capabilities);

      let streamError: unknown = null;
      let requestBody: BodyInit;
      if (packReader.finished) {
        requestBody = concatBytes([receiveHeader, initialPack]);
      } else {
        let stage: "header" | "initial" | "stream" = "header";
        requestBody = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              if (stage === "header") {
                stage = "initial";
                controller.enqueue(receiveHeader);
                return;
              }
              if (stage === "initial") {
                stage = "stream";
                controller.enqueue(initialPack);
                return;
              }
              const next = await packReader.nextChunk();
              if (!next) {
                controller.close();
                return;
              }
              controller.enqueue(next);
            } catch (error) {
              streamError = error;
              controller.error(error);
            }
          },
          async cancel() {
            await packReader.cancel();
          },
        });
      }

      const receiveUrl = `${stripTrailingSlashes(created.remote)}/git-receive-pack`;
      let receiveResponse: Response;
      try {
        const init: StreamingRequestInit = {
          method: "POST",
          headers: {
            Authorization: artifactsAuth,
            "Content-Type": "application/x-git-receive-pack-request",
            Accept: "application/x-git-receive-pack-result",
            "User-Agent": "cloudflare-git",
          },
          body: requestBody,
          redirect: "manual",
          signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
          ...(requestBody instanceof ReadableStream
            ? { duplex: "half" as const }
            : {}),
        };
        receiveResponse = await fetch(receiveUrl, init);
      } catch (error) {
        if (streamError) throw streamError;
        if (error instanceof Error && error.name === "TimeoutError") {
          throw conflict("Repository transfer timed out. Try again.");
        }
        throw conflict("Could not push imported data to Cloudflare Artifacts");
      }

      if (streamError) throw streamError;
      if (receiveResponse.status >= 300 && receiveResponse.status < 400) {
        throw conflict("Cloudflare Artifacts returned an unexpected redirect");
      }
      if (receiveResponse.status === 413) {
        throw conflict(
          "This private repository exceeds the 64 MiB direct-import limit. Deploy on a public HTTPS hostname for shallow proxy imports, or import a single branch."
        );
      }
      if (!receiveResponse.ok) {
        throw conflict(
          `Cloudflare Artifacts rejected the imported repository (${receiveResponse.status})`
        );
      }

      const statusBytes = await readBoundedBytes(
        receiveResponse,
        MAX_RECEIVE_STATUS_BYTES,
        "Cloudflare Artifacts returned an oversized status response"
      );
      parseReceivePackStatus(statusBytes, expectReportStatus);
    } finally {
      await packReader.cancel();
    }

    return {
      created,
      defaultBranch: selected.defaultBranch,
      importedRefs: selected.refs.length,
    };
  } finally {
    await storage.revokeToken(input.repoName, created.token).catch(() => false);
  }
}
