import { describe, expect, it, vi } from "vitest";
import { WorkerGitStorage } from "@worker/artifacts/worker-storage";

function withDisposer<T extends object>(value: T) {
  const dispose = vi.fn();
  Object.defineProperty(value, Symbol.dispose, {
    value: dispose,
    enumerable: false,
    configurable: true,
  });
  return { value, dispose };
}

describe("WorkerGitStorage RPC disposal", () => {
  it("clones plain-data RPC payloads and disposes Cap'n Web disposers immediately", async () => {
    const created = withDisposer({
      id: "repo-1",
      name: "p-test",
      description: "Demo",
      defaultBranch: "main",
      remote: "https://acc.artifacts.cloudflare.net/git/ns/p-test.git",
      token: "art_v1_abc",
    });
    const imported = withDisposer({
      id: "repo-2",
      name: "p-import",
      description: "Imported",
      defaultBranch: "main",
      remote: "https://acc.artifacts.cloudflare.net/git/ns/p-import.git",
      token: "art_v1_imp",
    });
    const info = withDisposer({
      id: "repo-1",
      name: "p-test",
      description: "Demo",
      defaultBranch: "main",
      createdAt: "2026-12-10T00:00:00Z",
      updatedAt: "2026-12-10T00:00:00Z",
      lastPushAt: null,
      source: null,
      readOnly: false,
      remote: "https://acc.artifacts.cloudflare.net/git/ns/p-test.git",
    });
    const token = withDisposer({
      id: "tok-1",
      plaintext: "art_v1_secret?expires=999",
      scope: "read" as const,
      expiresAt: "2026-12-10T01:00:00Z",
    });
    const tokenList = withDisposer({
      tokens: [
        {
          id: "tok-1",
          scope: "read" as const,
          state: "active" as const,
          createdAt: "2026-12-10T00:00:00Z",
          expiresAt: "2026-12-10T01:00:00Z",
        },
      ],
      total: 1,
    });
    const commit = withDisposer({
      hash: "a".repeat(40),
      treeHash: "b".repeat(40),
      message: "Initial commit",
      author: { name: "Ada", email: "ada@example.com" },
      committer: { name: "Ada", email: "ada@example.com" },
      parents: ["c".repeat(40)],
      authoredAt: 1700000000,
      committedAt: 1700000000,
    });
    const tree = withDisposer([
      {
        name: "README.md",
        mode: "100644",
        hash: "d".repeat(40),
        type: "blob" as const,
      },
    ]);
    const log = withDisposer([commit.value]);
    const disposableBlob = withDisposer(
      new Blob(["hello rpc"], { type: "text/plain" })
    );
    const plainBlob = new Blob(["hello prod"], { type: "text/plain" });

    const repoDisposes: Array<ReturnType<typeof vi.fn>> = [];
    const binding = {
      create: vi.fn(async () => created.value),
      import: vi.fn(async () => imported.value),
      delete: vi.fn(async () => true),
      get: vi.fn(async () => {
        const repoDispose = vi.fn();
        repoDisposes.push(repoDispose);
        const repo = {
          info: vi.fn(async () => info.value),
          createToken: vi.fn(async () => token.value),
          listTokens: vi.fn(async () => tokenList.value),
          revokeToken: vi.fn(async () => true),
          readCommit: vi.fn(async () => commit.value),
          readTree: vi.fn(async () => tree.value),
          readBlob: vi.fn(async () => disposableBlob.value),
          readFile: vi.fn(async () => plainBlob),
          log: vi.fn(async () => log.value),
        };
        Object.defineProperty(repo, Symbol.dispose, {
          value: repoDispose,
          enumerable: false,
          configurable: true,
        });
        return repo;
      }),
    };

    const storage = new WorkerGitStorage(binding as unknown as Artifacts);

    const createdOut = await storage.createRepository("p-test");
    expect(createdOut).toEqual({
      id: "repo-1",
      name: "p-test",
      description: "Demo",
      defaultBranch: "main",
      remote: "https://acc.artifacts.cloudflare.net/git/ns/p-test.git",
      token: "art_v1_abc",
    });
    expect(Symbol.dispose in createdOut).toBe(false);
    expect(created.dispose).toHaveBeenCalledTimes(1);

    const importedOut = await storage.importRepository("p-import", {
      source: { url: "https://example.com/repo.git" },
      target: { description: "Imported" },
    });
    expect(importedOut.id).toBe("repo-2");
    expect(Symbol.dispose in importedOut).toBe(false);
    expect(imported.dispose).toHaveBeenCalledTimes(1);

    // Run every repo method inside a single withRepository session
    const combined = await storage.withRepository("p-test", async (repo) => {
      const repoInfo = await repo.info();
      const minted = await repo.createToken("read", 60);
      const listed = await repo.listTokens();
      const revoked = await repo.revokeToken("tok-1");
      const readCommit = await repo.readCommit("a".repeat(40));
      const readTree = await repo.readTree("b".repeat(40));
      const readBlob = await repo.readBlob("d".repeat(40));
      const readFile = await repo.readFile({ ref: "main", path: "README.md" });
      const history = await repo.log({ ref: "main", limit: 1 });
      return {
        repoInfo,
        minted,
        listed,
        revoked,
        readCommit,
        readTree,
        readBlob,
        readFile,
        history,
      };
    });

    expect(binding.get).toHaveBeenCalledTimes(1);
    expect(repoDisposes[0]).toHaveBeenCalledTimes(1);

    // Every Cap'n Web disposer was invoked and no leaked disposer remains on outputs
    expect(info.dispose).toHaveBeenCalledTimes(1);
    expect(Symbol.dispose in combined.repoInfo).toBe(false);

    expect(token.dispose).toHaveBeenCalledTimes(1);
    expect(Symbol.dispose in combined.minted).toBe(false);

    expect(tokenList.dispose).toHaveBeenCalledTimes(1);
    expect(Symbol.dispose in combined.listed).toBe(false);
    expect(combined.listed.tokens).toHaveLength(1);

    expect(commit.dispose).toHaveBeenCalledTimes(1);
    expect(Symbol.dispose in combined.readCommit!).toBe(false);

    expect(tree.dispose).toHaveBeenCalledTimes(1);
    expect(Symbol.dispose in combined.readTree!).toBe(false);

    expect(log.dispose).toHaveBeenCalledTimes(1);
    expect(Symbol.dispose in combined.history).toBe(false);

    // Disposable Blob was materialized into a plain Blob and disposed
    expect(disposableBlob.dispose).toHaveBeenCalledTimes(1);
    expect(combined.readBlob).not.toBe(disposableBlob.value);
    expect(Symbol.dispose in combined.readBlob!).toBe(false);
    expect(await combined.readBlob!.text()).toBe("hello rpc");

    // Non-disposable production Blob is returned zero-copy
    expect(combined.readFile).toBe(plainBlob);
  });

  it("disposes the repository handle even if the callback throws", async () => {
    const repoDispose = vi.fn();
    const binding = {
      get: vi.fn(async () => {
        const repo = {
          info: vi.fn(async () => {
            throw new Error("boom");
          }),
        };
        Object.defineProperty(repo, Symbol.dispose, {
          value: repoDispose,
          enumerable: false,
          configurable: true,
        });
        return repo;
      }),
    };

    const storage = new WorkerGitStorage(binding as unknown as Artifacts);
    await expect(storage.getRepositoryInfo("p-fail")).rejects.toThrow("boom");
    expect(repoDispose).toHaveBeenCalledTimes(1);
  });
});
