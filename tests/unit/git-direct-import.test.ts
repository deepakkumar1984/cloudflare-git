import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreatedRepository, GitStorage } from "@worker/artifacts";
import {
  UploadPackReader,
  buildReceivePackHeader,
  buildUploadPackRequest,
  directImportPrivateRepository,
  encodePktLine,
  parseInfoRefs,
  parseReceivePackStatus,
  selectImportRefs,
} from "@worker/services/git-direct-import";
import { resolvePrivateImportProxyOrigin } from "@worker/services/project-imports";

const encoder = new TextEncoder();
const ZERO_SHA = "0".repeat(40);
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_TAG = "c".repeat(40);

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function flush(): Uint8Array {
  return encoder.encode("0000");
}

function streamInSlices(bytes: Uint8Array, sliceSize: number) {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const next = bytes.subarray(offset, offset + sliceSize);
      offset += sliceSize;
      controller.enqueue(next);
    },
  });
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "author@example.com",
      GIT_COMMITTER_NAME: "Test Author",
      GIT_COMMITTER_EMAIL: "author@example.com",
    },
  }).trim();
}

function runGitStateless(
  subcommand: "upload-pack" | "receive-pack",
  repoDir: string,
  extraArgs: string[],
  stdinBytes?: Uint8Array
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "git",
      [subcommand, "--stateless-rpc", ...extraArgs, repoDir],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `git ${subcommand} exited ${code}: ${Buffer.concat(err).toString("utf8")}`
          )
        );
        return;
      }
      const joined = Buffer.concat(out);
      const result = new Uint8Array(joined.byteLength);
      result.set(joined);
      resolve(result);
    });
    if (stdinBytes) {
      child.stdin.end(Buffer.from(stdinBytes));
    } else {
      child.stdin.end();
    }
  });
}

async function readBodyBytes(
  body: BodyInit | null | undefined
): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string") return encoder.encode(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof ReadableStream) {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    return concat(...chunks);
  }
  return new Uint8Array(await new Response(body).arrayBuffer());
}

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolvePrivateImportProxyOrigin", () => {
  it("returns null for localhost and HTTP origins with real Artifacts", () => {
    const baseEnv = {
      ARTIFACTS_FAKE: "false",
      APP_URL: "http://localhost:5173",
    } as unknown as Env;

    expect(
      resolvePrivateImportProxyOrigin(
        baseEnv,
        "http://localhost:5173/api/v1/groups/demo/projects/import"
      )
    ).toBeNull();
    expect(
      resolvePrivateImportProxyOrigin(
        baseEnv,
        "http://127.0.0.1:5173/api/v1/groups/demo/projects/import"
      )
    ).toBeNull();
    expect(
      resolvePrivateImportProxyOrigin(
        baseEnv,
        "https://localhost:5173/api/v1/groups/demo/projects/import"
      )
    ).toBeNull();
    expect(
      resolvePrivateImportProxyOrigin(
        baseEnv,
        "https://git.example.com/api/v1/groups/demo/projects/import"
      )
    ).toBe("https://git.example.com");
  });

  it("keeps localhost origin only when ARTIFACTS_FAKE is enabled in development", () => {
    const fakeDevEnv = {
      ARTIFACTS_FAKE: "true",
      ENVIRONMENT: "development",
      APP_URL: "http://localhost:5173",
    } as unknown as Env;

    expect(
      resolvePrivateImportProxyOrigin(
        fakeDevEnv,
        "http://localhost:5173/api/v1/groups/demo/projects/import"
      )
    ).toBe("http://localhost:5173");

    const fakeProdEnv = {
      ARTIFACTS_FAKE: "true",
      ENVIRONMENT: "production",
      APP_URL: "http://localhost:5173",
    } as unknown as Env;

    expect(
      resolvePrivateImportProxyOrigin(
        fakeProdEnv,
        "http://localhost:5173/api/v1/groups/demo/projects/import"
      )
    ).toBeNull();
  });
});

describe("Git Smart-HTTP pkt-line parsing", () => {
  it("parses info/refs, skips peeled and pull refs, and reads symref HEAD", () => {
    const payload = concat(
      encodePktLine("# service=git-upload-pack\n"),
      flush(),
      encodePktLine(
        `${SHA_A} HEAD\0multi_ack side-band-64k ofs-delta no-progress symref=HEAD:refs/heads/trunk\n`
      ),
      encodePktLine(`${SHA_A} refs/heads/trunk\n`),
      encodePktLine(`${SHA_B} refs/heads/feature/ui\n`),
      encodePktLine(`${SHA_B} refs/pull/42/head\n`),
      encodePktLine(`${SHA_TAG} refs/tags/v1.0.0\n`),
      encodePktLine(`${SHA_A} refs/tags/v1.0.0^{}\n`),
      flush()
    );

    const parsed = parseInfoRefs(payload, "git-upload-pack");
    expect(parsed.headTarget).toBe("refs/heads/trunk");
    expect(parsed.capabilities.has("side-band-64k")).toBe(true);
    expect(parsed.capabilities.has("ofs-delta")).toBe(true);
    expect(parsed.refs).toEqual([
      { name: "refs/heads/trunk", sha: SHA_A },
      { name: "refs/heads/feature/ui", sha: SHA_B },
      { name: "refs/tags/v1.0.0", sha: SHA_TAG },
    ]);

    expect(selectImportRefs(parsed, undefined, "main")).toEqual({
      refs: parsed.refs,
      defaultBranch: "trunk",
    });
    expect(selectImportRefs(parsed, "feature/ui", "main")).toEqual({
      refs: [{ name: "refs/heads/feature/ui", sha: SHA_B }],
      defaultBranch: "feature/ui",
    });
    expect(() => selectImportRefs(parsed, "missing", "main")).toThrow(
      'Branch "missing" was not found'
    );
  });

  it("rejects NUL bytes on subsequent ref lines and ignores malformed ref names", () => {
    const withEmbeddedNul = concat(
      encodePktLine("# service=git-upload-pack\n"),
      flush(),
      encodePktLine(`${SHA_A} refs/heads/main\0side-band-64k\n`),
      encodePktLine(`${SHA_B} refs/heads/evil\0extra-cap\n`),
      flush()
    );
    expect(() => parseInfoRefs(withEmbeddedNul, "git-upload-pack")).toThrow(
      /malformed ref advertisement/i
    );

    const withInvalidRefs = concat(
      encodePktLine("# service=git-upload-pack\n"),
      flush(),
      encodePktLine(
        `${SHA_A} HEAD\0symref=HEAD:refs/heads/../escape side-band-64k\n`
      ),
      encodePktLine(`${SHA_A} refs/heads/main\n`),
      encodePktLine(`${SHA_B} refs/heads/bad..name\n`),
      encodePktLine(`${SHA_B} refs/heads/has space\n`),
      encodePktLine(`${SHA_B} refs/heads/ctrl\x07char\n`),
      encodePktLine(`${SHA_B} refs/heads/--upload-pack=sh\n`),
      encodePktLine(`${SHA_B} refs/tags/-v1\n`),
      flush()
    );
    const parsed = parseInfoRefs(withInvalidRefs, "git-upload-pack");
    expect(parsed.headTarget).toBeNull();
    expect(parsed.refs).toEqual([{ name: "refs/heads/main", sha: SHA_A }]);
  });

  it("parses empty repository capabilities sentinel", () => {
    const payload = concat(
      encodePktLine("# service=git-receive-pack\n"),
      flush(),
      encodePktLine(`${ZERO_SHA} capabilities^{}\0report-status ofs-delta\n`),
      flush()
    );

    const parsed = parseInfoRefs(payload, "git-receive-pack");
    expect(parsed.refs).toEqual([]);
    expect(parsed.capabilities.has("report-status")).toBe(true);
    expect(parsed.capabilities.has("ofs-delta")).toBe(true);
  });

  it("demuxes side-band-64k across 1-byte chunks and skips progress packets", async () => {
    const fakePack = concat(
      encoder.encode("PACK"),
      new Uint8Array([0, 0, 0, 2, 0, 0, 0, 0]),
      new Uint8Array(20).fill(0xab)
    );
    const body = concat(
      encodePktLine("NAK\n"),
      encodePktLine(concat(new Uint8Array([2]), encoder.encode("Counting..."))),
      encodePktLine(concat(new Uint8Array([1]), fakePack.subarray(0, 7))),
      encodePktLine(concat(new Uint8Array([2]), encoder.encode("Done.\n"))),
      encodePktLine(concat(new Uint8Array([1]), fakePack.subarray(7))),
      flush()
    );

    const reader = new UploadPackReader(streamInSlices(body, 1), true, 1024);
    const received: Uint8Array[] = [await reader.readInitialChunk()];
    while (true) {
      const next = await reader.nextChunk();
      if (!next) break;
      received.push(next);
    }
    expect(concat(...received)).toEqual(fakePack);
  });

  it("surfaces band-3 provider errors and pack size limit errors", async () => {
    const errorStream = concat(
      encodePktLine("NAK\n"),
      encodePktLine(
        concat(new Uint8Array([3]), encoder.encode("repository is disabled\n"))
      ),
      flush()
    );
    const errReader = new UploadPackReader(
      streamInSlices(errorStream, 5),
      true,
      1024
    );
    await expect(errReader.readInitialChunk()).rejects.toThrow(
      "repository is disabled"
    );

    const oversized = concat(
      encodePktLine("NAK\n"),
      encodePktLine(
        concat(
          new Uint8Array([1]),
          encoder.encode("PACK"),
          new Uint8Array(64).fill(1)
        )
      ),
      flush()
    );
    const limitReader = new UploadPackReader(
      streamInSlices(oversized, 16),
      true,
      32
    );
    await expect(
      (async () => {
        await limitReader.readInitialChunk();
        while (await limitReader.nextChunk()) {
          // drain until limit triggers
        }
      })()
    ).rejects.toThrow("64 MiB");
  });

  it("builds requests and validates receive-pack report-status output", () => {
    const req = buildUploadPackRequest(
      [SHA_A, SHA_B],
      new Set(["side-band-64k", "ofs-delta", "no-progress"]),
      new Set(["report-status", "ofs-delta"])
    );
    expect(req.useSideBand).toBe(true);
    expect(new TextDecoder().decode(req.body)).toContain(
      `want ${SHA_A} side-band-64k no-progress ofs-delta\n`
    );

    const header = buildReceivePackHeader(
      [{ name: "refs/heads/main", sha: SHA_A }],
      new Set(["report-status"])
    );
    expect(header.expectReportStatus).toBe(true);
    expect(new TextDecoder().decode(header.header)).toContain(
      `${ZERO_SHA} ${SHA_A} refs/heads/main\0report-status\n`
    );

    const okStatus = concat(
      encodePktLine("unpack ok\n"),
      encodePktLine("ok refs/heads/main\n"),
      flush()
    );
    expect(() => parseReceivePackStatus(okStatus, true)).not.toThrow();

    const ngStatus = concat(
      encodePktLine("unpack ok\n"),
      encodePktLine("ng refs/heads/main hook declined\n"),
      flush()
    );
    expect(() => parseReceivePackStatus(ngStatus, true)).toThrow(
      "hook declined"
    );
  });
});

describe("directImportPrivateRepository with real git binaries", () => {
  function createFixtureRepos() {
    const root = mkdtempSync(join(tmpdir(), "cf-git-direct-import-"));
    tempDirs.push(root);
    const work = join(root, "work");
    const sourceBare = join(root, "source.git");
    const targetBare = join(root, "target.git");

    mkdirSync(work, { recursive: true });
    git(work, ["init", "-b", "main"]);
    writeFileSync(join(work, "README.md"), "# Private Repo\n");
    mkdirSync(join(work, "src"), { recursive: true });
    writeFileSync(join(work, "src/index.ts"), "export const answer = 42;\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "Initial commit"]);

    writeFileSync(join(work, "src/index.ts"), "export const answer = 43;\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "Update answer"]);
    git(work, ["tag", "-a", "v1.0.0", "-m", "Release 1.0.0"]);
    git(work, ["tag", "latest"]);

    git(work, ["checkout", "-b", "feature/import-test"]);
    writeFileSync(join(work, "feature.txt"), "branch content\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "Add feature file"]);
    git(work, ["checkout", "main"]);

    git(root, ["clone", "--bare", work, sourceBare]);
    git(root, ["init", "--bare", "-b", "main", targetBare]);
    return { sourceBare, targetBare };
  }

  function stubGitFetch(
    sourceBare: string,
    targetBare: string,
    sliceSize: number
  ) {
    const calls: Array<{ url: string; method: string; auth: string | null }> =
      [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        const auth = new Headers(init?.headers).get("authorization");
        calls.push({ url, method, auth });

        if (
          url ===
          "https://github.com/acme/private-app.git/info/refs?service=git-upload-pack"
        ) {
          const advertised = await runGitStateless("upload-pack", sourceBare, [
            "--advertise-refs",
          ]);
          return new Response(
            concat(
              encodePktLine("# service=git-upload-pack\n"),
              flush(),
              advertised
            ),
            {
              status: 200,
              headers: {
                "content-type": "application/x-git-upload-pack-advertisement",
              },
            }
          );
        }

        if (url === "https://github.com/acme/private-app.git/git-upload-pack") {
          const body = await readBodyBytes(init?.body);
          const packResponse = await runGitStateless(
            "upload-pack",
            sourceBare,
            [],
            body
          );
          return new Response(streamInSlices(packResponse, sliceSize), {
            status: 200,
            headers: {
              "content-type": "application/x-git-upload-pack-result",
            },
          });
        }

        if (
          url ===
          "https://acct.artifacts.cloudflare.net/git/ns/p-direct.git/info/refs?service=git-receive-pack"
        ) {
          const advertised = await runGitStateless("receive-pack", targetBare, [
            "--advertise-refs",
          ]);
          return new Response(
            concat(
              encodePktLine("# service=git-receive-pack\n"),
              flush(),
              advertised
            ),
            {
              status: 200,
              headers: {
                "content-type": "application/x-git-receive-pack-advertisement",
              },
            }
          );
        }

        if (
          url ===
          "https://acct.artifacts.cloudflare.net/git/ns/p-direct.git/git-receive-pack"
        ) {
          const body = await readBodyBytes(init?.body);
          const status = await runGitStateless(
            "receive-pack",
            targetBare,
            [],
            body
          );
          return new Response(status, {
            status: 200,
            headers: {
              "content-type": "application/x-git-receive-pack-result",
            },
          });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      })
    );

    return calls;
  }

  function mockStorage() {
    const revoked: Array<{ repo: string; token: string }> = [];
    const createdCalls: Array<{
      name: string;
      opts?: { description?: string; setDefaultBranch?: string };
    }> = [];
    const storage = {
      async createRepository(
        name: string,
        opts?: { description?: string; setDefaultBranch?: string }
      ): Promise<CreatedRepository> {
        createdCalls.push({ name, opts });
        return {
          id: "repo-1",
          name,
          description: opts?.description ?? null,
          defaultBranch: opts?.setDefaultBranch ?? "main",
          remote: `https://acct.artifacts.cloudflare.net/git/ns/${name}.git`,
          token: "art_v2_x_deadbeef?expires=9999999999",
        };
      },
      async revokeToken(repo: string, token: string): Promise<boolean> {
        revoked.push({ repo, token });
        return true;
      },
    } as unknown as GitStorage;
    return { storage, revoked, createdCalls };
  }

  it("transfers all branches and tags over streamed smart-HTTP and passes git fsck", async () => {
    const { sourceBare, targetBare } = createFixtureRepos();
    // Slice response into 17-byte chunks so the streaming ReadableStream path runs.
    const calls = stubGitFetch(sourceBare, targetBare, 17);
    const { storage, revoked } = mockStorage();

    const result = await directImportPrivateRepository(storage, {
      repoName: "p-direct",
      provider: "github",
      remoteUrl: "https://github.com/acme/private-app.git",
      token: "ghp_secret_token",
      defaultBranch: "main",
      description: "Imported private repo",
    });

    expect(result.defaultBranch).toBe("main");
    expect(result.importedRefs).toBe(4);
    expect(revoked).toEqual([
      { repo: "p-direct", token: "art_v2_x_deadbeef?expires=9999999999" },
    ]);
    expect(calls).toHaveLength(4);
    expect(calls[0]!.auth).toBe(
      `Basic ${Buffer.from("x-access-token:ghp_secret_token").toString("base64")}`
    );
    expect(calls[1]!.auth).toBe("Bearer art_v2_x_deadbeef?expires=9999999999");
    expect(calls[2]!.auth).toBe(
      `Basic ${Buffer.from("x-access-token:ghp_secret_token").toString("base64")}`
    );
    expect(calls[3]!.auth).toBe("Bearer art_v2_x_deadbeef?expires=9999999999");

    expect(git(targetBare, ["rev-parse", "refs/heads/main"])).toBe(
      git(sourceBare, ["rev-parse", "refs/heads/main"])
    );
    expect(
      git(targetBare, ["rev-parse", "refs/heads/feature/import-test"])
    ).toBe(git(sourceBare, ["rev-parse", "refs/heads/feature/import-test"]));
    expect(git(targetBare, ["rev-parse", "refs/tags/v1.0.0"])).toBe(
      git(sourceBare, ["rev-parse", "refs/tags/v1.0.0"])
    );
    expect(git(targetBare, ["rev-parse", "refs/tags/latest"])).toBe(
      git(sourceBare, ["rev-parse", "refs/tags/latest"])
    );
    expect(git(targetBare, ["show", "refs/heads/main:src/index.ts"])).toBe(
      "export const answer = 43;"
    );
    expect(git(targetBare, ["fsck", "--full"])).toBe("");
  });

  it("imports only the requested branch when branch is specified", async () => {
    const { sourceBare, targetBare } = createFixtureRepos();
    // Large slice exercises the single-buffer path as well.
    stubGitFetch(sourceBare, targetBare, 1024 * 1024);
    const { storage, createdCalls } = mockStorage();

    const result = await directImportPrivateRepository(storage, {
      repoName: "p-direct",
      provider: "github",
      remoteUrl: "https://github.com/acme/private-app.git",
      token: "ghp_secret_token",
      defaultBranch: "main",
      branch: "feature/import-test",
      description: "Branch import",
    });

    expect(result.defaultBranch).toBe("feature/import-test");
    expect(result.importedRefs).toBe(1);
    expect(createdCalls[0]!.opts?.setDefaultBranch).toBe("feature/import-test");
    expect(git(targetBare, ["for-each-ref", "--format=%(refname)"])).toBe(
      "refs/heads/feature/import-test"
    );
    expect(git(targetBare, ["fsck", "--full"])).toBe("");
  });

  it("handles an empty upstream repository cleanly", async () => {
    const root = mkdtempSync(join(tmpdir(), "cf-git-direct-empty-"));
    tempDirs.push(root);
    const sourceBare = join(root, "empty-source.git");
    const targetBare = join(root, "empty-target.git");
    git(root, ["init", "--bare", "-b", "main", sourceBare]);
    git(root, ["init", "--bare", "-b", "main", targetBare]);

    stubGitFetch(sourceBare, targetBare, 64);
    const { storage, revoked } = mockStorage();

    const result = await directImportPrivateRepository(storage, {
      repoName: "p-direct",
      provider: "github",
      remoteUrl: "https://github.com/acme/private-app.git",
      token: "ghp_secret_token",
      defaultBranch: "main",
      description: "Empty repo",
    });

    expect(result.importedRefs).toBe(0);
    expect(revoked).toHaveLength(1);
    expect(git(targetBare, ["for-each-ref"])).toBe("");
  });
});
