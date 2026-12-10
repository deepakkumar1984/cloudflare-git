import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ArtifactsCommit,
  ArtifactsRepoInfo,
  ArtifactsRepoLike,
  ArtifactsTreeEntry,
  ArtifactsTreeEntryType,
  GitStorage,
} from "@worker/artifacts/types";
import { AppError } from "@worker/lib/errors";
import {
  createRemoteRef,
  deleteRemoteRef,
  gitTreeSortCompare,
  hashGitObject,
  mergeRemoteBranches,
} from "@worker/services/git-write";

const encoder = new TextEncoder();
const tempDirs: string[] = [];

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

function writeRepoFile(repoDir: string, relPath: string, content: string) {
  const full = join(repoDir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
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

function modeToType(mode: string): ArtifactsTreeEntryType {
  if (mode === "040000" || mode === "40000") return "tree";
  if (mode === "100755") return "exec";
  if (mode === "120000") return "symlink";
  if (mode === "160000") return "gitlink";
  return "blob";
}

function createBareGitStorage(bareDir: string, remoteUrl: string): GitStorage {
  const repoLike: ArtifactsRepoLike = {
    async info(): Promise<ArtifactsRepoInfo> {
      return {
        id: "bare-test",
        name: "bare-test",
        description: null,
        defaultBranch: "main",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastPushAt: null,
        source: null,
        readOnly: false,
        remote: remoteUrl,
      };
    },
    async createToken(scope = "write") {
      return {
        id: "tok_1",
        plaintext: "art_v1_testtoken1234567890?expires=9999999999",
        scope,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    async listTokens() {
      return { tokens: [], total: 0 };
    },
    async revokeToken() {
      return true;
    },
    async readCommit(hash: string): Promise<ArtifactsCommit | null> {
      try {
        const raw = git(bareDir, ["cat-file", "-p", hash]);
        const split = raw.indexOf("\n\n");
        const header = split >= 0 ? raw.slice(0, split) : raw;
        const message = split >= 0 ? raw.slice(split + 2) : "";
        let treeHash = "";
        const parents: string[] = [];
        let author = { name: "Unknown", email: "unknown@example.com" };
        let committer = { name: "Unknown", email: "unknown@example.com" };
        let authoredAt = 0;
        let committedAt = 0;
        for (const line of header.split("\n")) {
          if (line.startsWith("tree ")) treeHash = line.slice(5);
          else if (line.startsWith("parent ")) parents.push(line.slice(7));
          else if (line.startsWith("author ")) {
            const match = /^author (.+) <([^>]+)> (\d+)/.exec(line);
            if (match) {
              author = { name: match[1]!, email: match[2]! };
              authoredAt = Number(match[3]);
            }
          } else if (line.startsWith("committer ")) {
            const match = /^committer (.+) <([^>]+)> (\d+)/.exec(line);
            if (match) {
              committer = { name: match[1]!, email: match[2]! };
              committedAt = Number(match[3]);
            }
          }
        }
        return {
          hash,
          treeHash,
          message,
          author,
          committer,
          parents,
          authoredAt,
          committedAt,
        };
      } catch {
        return null;
      }
    },
    async readTree(hash: string): Promise<ArtifactsTreeEntry[] | null> {
      try {
        const out = execFileSync("git", ["ls-tree", "-z", hash], {
          cwd: bareDir,
          encoding: "utf8",
        });
        if (!out) return [];
        const entries: ArtifactsTreeEntry[] = [];
        for (const record of out.split("\0")) {
          if (!record) continue;
          const tab = record.indexOf("\t");
          if (tab < 0) continue;
          const meta = record.slice(0, tab).split(" ");
          const mode = meta[0]!;
          const oid = meta[2]!;
          const name = record.slice(tab + 1);
          entries.push({
            name,
            mode: mode.replace(/^0+/, ""),
            hash: oid,
            type: modeToType(mode),
          });
        }
        return entries;
      } catch {
        return null;
      }
    },
    async readBlob(hash: string): Promise<Blob | null> {
      try {
        const buf = execFileSync("git", ["cat-file", "blob", hash], {
          cwd: bareDir,
        });
        return new Blob([buf]);
      } catch {
        return null;
      }
    },
    async readFile() {
      return null;
    },
    async log() {
      return [];
    },
  };

  return {
    createRepository: async () => {
      throw new Error("not implemented");
    },
    importRepository: async () => {
      throw new Error("not implemented");
    },
    getRepositoryInfo: () => repoLike.info(),
    deleteRepository: async () => true,
    withRepository: (_name, fn) => fn(repoLike),
    createToken: (_name, scope) => repoLike.createToken(scope),
    revokeToken: async () => true,
    listTokens: async () => [],
    readCommit: (_name, sha) => repoLike.readCommit(sha),
    readTree: (_name, hash) => repoLike.readTree(hash),
    readBlob: (_name, hash) => repoLike.readBlob(hash),
    readFile: async () => null,
    log: async () => [],
    listRefs: async () => [],
    createRef: async () => {},
    deleteRef: async () => {},
    mergeBranches: async () => {
      throw new Error("not implemented");
    },
  };
}

function stubReceivePackFetch(bareDir: string, remoteUrl: string) {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === `${remoteUrl}/info/refs?service=git-receive-pack`) {
        const adv = await runGitStateless("receive-pack", bareDir, [
          "--advertise-refs",
        ]);
        const header = encoder.encode("001f# service=git-receive-pack\n0000");
        const combined = new Uint8Array(header.byteLength + adv.byteLength);
        combined.set(header, 0);
        combined.set(adv, header.byteLength);
        return new Response(combined, {
          status: 200,
          headers: {
            "Content-Type": "application/x-git-receive-pack-advertisement",
          },
        });
      }
      if (url === `${remoteUrl}/git-receive-pack`) {
        const body = init?.body
          ? new Uint8Array(await new Response(init.body).arrayBuffer())
          : new Uint8Array(0);
        const out = await runGitStateless("receive-pack", bareDir, [], body);
        return new Response(out, {
          status: 200,
          headers: { "Content-Type": "application/x-git-receive-pack-result" },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
  );
}

function setupRepoPair() {
  const dir = mkdtempSync(join(tmpdir(), "cf-git-write-"));
  tempDirs.push(dir);
  const work = join(dir, "work");
  const bare = join(dir, "bare.git");
  git(dir, ["init", "-b", "main", work]);
  writeRepoFile(
    work,
    "README.md",
    [
      "# Project",
      "",
      "Line 1",
      "Line 2",
      "Line 3",
      "Line 4",
      "Line 5",
      "Line 6",
      "Line 7",
      "Line 8",
      "",
    ].join("\n")
  );
  writeRepoFile(work, "foo-bar.txt", "dash file\n");
  writeRepoFile(work, "foo/nested.txt", "nested file\n");
  git(work, ["add", "."]);
  git(work, ["commit", "-m", "Initial commit"]);
  git(dir, ["clone", "--bare", work, bare]);
  return { dir, work, bare };
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Git object formatting", () => {
  it("sorts directories using Git trailing-slash byte order", () => {
    const entries = [
      { name: "foo_bar", type: "blob" as const },
      { name: "foo", type: "tree" as const },
      { name: "foo.txt", type: "blob" as const },
      { name: "foo-bar", type: "blob" as const },
    ];
    entries.sort(gitTreeSortCompare);
    expect(entries.map((entry) => entry.name)).toEqual([
      "foo-bar",
      "foo.txt",
      "foo",
      "foo_bar",
    ]);
  });

  it("matches git hash-object for blobs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cf-git-hash-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "sample.txt"), "hello artifacts\n");
    const expected = git(dir, ["hash-object", "sample.txt"]);
    const actual = await hashGitObject(
      "blob",
      encoder.encode("hello artifacts\n")
    );
    expect(actual).toBe(expected);
  });
});

describe("Smart-HTTP ref creation, deletion, and server-side merge", () => {
  it("creates and deletes branches via real git receive-pack", async () => {
    const { bare } = setupRepoPair();
    const remoteUrl = "https://artifacts.test/git/ns/repo.git";
    stubReceivePackFetch(bare, remoteUrl);
    const storage = createBareGitStorage(bare, remoteUrl);
    const mainSha = git(bare, ["rev-parse", "refs/heads/main"]);

    await createRemoteRef(
      storage,
      "repo",
      "refs/heads/feature/new-ui",
      mainSha
    );
    expect(git(bare, ["rev-parse", "refs/heads/feature/new-ui"])).toBe(mainSha);

    await deleteRemoteRef(
      storage,
      "repo",
      "refs/heads/feature/new-ui",
      mainSha
    );
    const refs = git(bare, ["for-each-ref", "--format=%(refname)"]).split("\n");
    expect(refs).toEqual(["refs/heads/main"]);
    expect(() => git(bare, ["fsck", "--full"])).not.toThrow();
  });

  it("performs fast-forward merges over git-receive-pack", async () => {
    const { work, bare } = setupRepoPair();
    const baseSha = git(work, ["rev-parse", "HEAD"]);
    git(work, ["checkout", "-b", "feature/ff"]);
    writeRepoFile(work, "added.txt", "fast forward\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "Add file"]);
    git(work, ["push", bare, "feature/ff"]);
    const sourceSha = git(bare, ["rev-parse", "refs/heads/feature/ff"]);

    const remoteUrl = "https://artifacts.test/git/ns/repo.git";
    stubReceivePackFetch(bare, remoteUrl);
    const storage = createBareGitStorage(bare, remoteUrl);

    const result = await mergeRemoteBranches(storage, "repo", {
      sourceSha,
      targetBranch: "main",
      targetSha: baseSha,
      baseSha,
      strategy: "fast_forward",
      message: "Fast-forward merge",
      author: { name: "Merger", email: "merger@example.com" },
    });

    expect(result.detection).toBe("fast_forward");
    expect(result.sha).toBe(sourceSha);
    expect(git(bare, ["rev-parse", "refs/heads/main"])).toBe(sourceSha);
    expect(() => git(bare, ["fsck", "--full"])).not.toThrow();
  });

  it("creates a valid 3-way merge commit for diverged branches and disjoint same-file edits", async () => {
    const { work, bare } = setupRepoPair();
    const baseSha = git(work, ["rev-parse", "HEAD"]);

    // Feature branch edits bottom of README.md and adds a new nested file
    git(work, ["checkout", "-b", "feature/diverge"]);
    writeRepoFile(
      work,
      "README.md",
      [
        "# Project",
        "",
        "Line 1",
        "Line 2",
        "Line 3",
        "Line 4",
        "Line 5",
        "Line 6",
        "Line 7",
        "Line 8 updated by feature",
        "",
      ].join("\n")
    );
    writeRepoFile(work, "src/feature.ts", "export const feature = true;\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "Feature changes"]);
    git(work, ["push", bare, "feature/diverge"]);

    // Main branch edits top of README.md and adds another file
    git(work, ["checkout", "main"]);
    writeRepoFile(
      work,
      "README.md",
      [
        "# Project (main updated)",
        "",
        "Line 1",
        "Line 2",
        "Line 3",
        "Line 4",
        "Line 5",
        "Line 6",
        "Line 7",
        "Line 8",
        "",
      ].join("\n")
    );
    writeRepoFile(work, "foo.txt", "dot file next to foo dir\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "Main changes"]);
    git(work, ["push", bare, "main"]);

    const targetSha = git(bare, ["rev-parse", "refs/heads/main"]);
    const sourceSha = git(bare, ["rev-parse", "refs/heads/feature/diverge"]);

    const remoteUrl = "https://artifacts.test/git/ns/repo.git";
    stubReceivePackFetch(bare, remoteUrl);
    const storage = createBareGitStorage(bare, remoteUrl);

    const result = await mergeRemoteBranches(storage, "repo", {
      sourceSha,
      targetBranch: "main",
      targetSha,
      baseSha,
      strategy: "merge_commit",
      message: "Merge branch 'feature/diverge' into 'main'",
      author: { name: "Merger", email: "merger@example.com" },
    });

    expect(result.detection).toBe("merge_commit");
    expect(result.commit.parents).toEqual([targetSha, sourceSha]);
    expect(git(bare, ["rev-parse", "refs/heads/main"])).toBe(result.sha);
    expect(() => git(bare, ["fsck", "--full"])).not.toThrow();

    const mergedReadme = git(bare, ["show", "refs/heads/main:README.md"]);
    expect(mergedReadme).toContain("# Project (main updated)");
    expect(mergedReadme).toContain("Line 8 updated by feature");
    expect(git(bare, ["show", "refs/heads/main:src/feature.ts"])).toBe(
      "export const feature = true;"
    );
    expect(git(bare, ["show", "refs/heads/main:foo.txt"])).toBe(
      "dot file next to foo dir"
    );
    expect(git(bare, ["show", "refs/heads/main:foo/nested.txt"])).toBe(
      "nested file"
    );
  });

  it("reports merge conflicts cleanly without modifying target branch", async () => {
    const { work, bare } = setupRepoPair();
    const baseSha = git(work, ["rev-parse", "HEAD"]);

    git(work, ["checkout", "-b", "feature/conflict"]);
    writeRepoFile(work, "foo-bar.txt", "feature version\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "Feature conflict edit"]);
    git(work, ["push", bare, "feature/conflict"]);

    git(work, ["checkout", "main"]);
    writeRepoFile(work, "foo-bar.txt", "main version\n");
    git(work, ["add", "."]);
    git(work, ["commit", "-m", "Main conflict edit"]);
    git(work, ["push", bare, "main"]);

    const targetSha = git(bare, ["rev-parse", "refs/heads/main"]);
    const sourceSha = git(bare, ["rev-parse", "refs/heads/feature/conflict"]);

    const remoteUrl = "https://artifacts.test/git/ns/repo.git";
    stubReceivePackFetch(bare, remoteUrl);
    const storage = createBareGitStorage(bare, remoteUrl);

    let caught: unknown = null;
    try {
      await mergeRemoteBranches(storage, "repo", {
        sourceSha,
        targetBranch: "main",
        targetSha,
        baseSha,
        strategy: "merge_commit",
        message: "Merge conflict test",
        author: { name: "Merger", email: "merger@example.com" },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AppError);
    const appError = caught as AppError;
    expect(appError.status).toBe(409);
    expect(appError.details).toEqual({ conflicts: ["foo-bar.txt"] });
    expect(git(bare, ["rev-parse", "refs/heads/main"])).toBe(targetSha);
  });
});
