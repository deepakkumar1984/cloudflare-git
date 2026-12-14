import git from "isomorphic-git";
import http from "isomorphic-git/http/web";
import {
  type ArtifactsCommit,
  type ArtifactsRepoInfo,
  type ArtifactsRepoLike,
  type ArtifactsToken,
  type ArtifactsTokenInfo,
  type ArtifactsTreeEntry,
  type CreatedRepository,
  type GitStorage,
  type ImportRepositoryInput,
  type MergeBranchesInput,
  type MergeBranchesResult,
  type ServerRef,
  stripTokenExpiry,
} from "./types";
import { MAX_RAW_FILE_BYTES } from "@shared/constants";
import { tooLarge } from "@worker/lib/errors";
import {
  createRemoteRef,
  deleteRemoteRef,
  mergeRemoteBranches,
} from "@worker/services/git-write";

type MaybeDisposable = { [Symbol.dispose]?: () => void };
type DisposableRepo = ArtifactsRepo & MaybeDisposable;

function hasDisposer(value: unknown): value is MaybeDisposable {
  if (!value || (typeof value !== "object" && typeof value !== "function")) {
    return false;
  }
  return typeof (value as MaybeDisposable)[Symbol.dispose] === "function";
}

/**
 * Releases Cap'n Web / workerd RPC stubs and plain-object RPC return payloads.
 * Under remote-binding dev (`workers-sdk#15830`), Cap'n Web attaches an own
 * `Symbol.dispose` to every returned object/array; leaving those undisposed
 * pins the underlying remote-proxy WebSocket session open until Cloudflare
 * load-sheds it with `Error: internal error; reference = ...`.
 */
function disposeRpcValue(value: unknown): void {
  if (!hasDisposer(value)) return;
  try {
    value[Symbol.dispose]?.();
  } catch {
    // The remote proxy or service may already have released the capability.
  }
}

function cloneCreatedRepository(created: CreatedRepository): CreatedRepository {
  return {
    id: created.id,
    name: created.name,
    description: created.description,
    defaultBranch: created.defaultBranch,
    remote: created.remote,
    token: created.token,
  };
}

function cloneRepoInfo(info: ArtifactsRepoInfo): ArtifactsRepoInfo {
  return {
    id: info.id,
    name: info.name,
    description: info.description,
    defaultBranch: info.defaultBranch,
    createdAt: info.createdAt,
    updatedAt: info.updatedAt,
    lastPushAt: info.lastPushAt,
    source: info.source,
    readOnly: info.readOnly,
    remote: info.remote,
  };
}

function cloneToken(token: ArtifactsToken): ArtifactsToken {
  return {
    id: token.id,
    plaintext: token.plaintext,
    scope: token.scope,
    expiresAt: token.expiresAt,
  };
}

function cloneTokenInfo(token: ArtifactsTokenInfo): ArtifactsTokenInfo {
  return {
    id: token.id,
    scope: token.scope,
    state: token.state,
    createdAt: token.createdAt,
    expiresAt: token.expiresAt,
  };
}

function cloneCommit(commit: ArtifactsCommit): ArtifactsCommit {
  return {
    hash: commit.hash,
    treeHash: commit.treeHash,
    message: commit.message,
    author: {
      name: commit.author.name,
      email: commit.author.email,
    },
    committer: {
      name: commit.committer.name,
      email: commit.committer.email,
    },
    parents: [...commit.parents],
    authoredAt: commit.authoredAt,
    committedAt: commit.committedAt,
  };
}

function cloneTreeEntry(entry: ArtifactsTreeEntry): ArtifactsTreeEntry {
  return {
    name: entry.name,
    mode: entry.mode,
    hash: entry.hash,
    type: entry.type,
  };
}

async function materializeDisposableBlob(
  blob: Blob | null,
  maxBytes?: number
): Promise<Blob | null> {
  if (!blob) return null;
  if (maxBytes !== undefined && blob.size > maxBytes) {
    disposeRpcValue(blob);
    throw tooLarge(
      "File is too large to download via the web interface. Clone the repository over Git instead."
    );
  }
  if (!hasDisposer(blob)) return blob;
  try {
    const bytes = await blob.arrayBuffer();
    return new Blob([bytes], { type: blob.type });
  } finally {
    disposeRpcValue(blob);
  }
}

function wrapRepositoryHandle(repo: ArtifactsRepo): ArtifactsRepoLike {
  return {
    async info() {
      const raw = await repo.info();
      try {
        return cloneRepoInfo(raw);
      } finally {
        disposeRpcValue(raw);
      }
    },
    async createToken(scope, ttl) {
      const raw = await repo.createToken(scope, ttl);
      try {
        return cloneToken(raw);
      } finally {
        disposeRpcValue(raw);
      }
    },
    async listTokens() {
      const raw = await repo.listTokens();
      try {
        return {
          tokens: raw.tokens.map(cloneTokenInfo),
          total: raw.total,
        };
      } finally {
        disposeRpcValue(raw);
      }
    },
    async revokeToken(tokenOrId) {
      const raw = await repo.revokeToken(tokenOrId);
      disposeRpcValue(raw);
      return Boolean(raw);
    },
    async readCommit(hash) {
      const raw = await repo.readCommit(hash);
      try {
        return raw ? cloneCommit(raw) : null;
      } finally {
        disposeRpcValue(raw);
      }
    },
    async readTree(hash) {
      const raw = await repo.readTree(hash);
      try {
        return raw ? raw.map(cloneTreeEntry) : null;
      } finally {
        disposeRpcValue(raw);
      }
    },
    async readBlob(hash) {
      return materializeDisposableBlob(
        await repo.readBlob(hash),
        MAX_RAW_FILE_BYTES
      );
    },
    async readFile(args) {
      return materializeDisposableBlob(
        await repo.readFile(args),
        MAX_RAW_FILE_BYTES
      );
    },
    async log(opts) {
      const raw = await repo.log(opts);
      try {
        return raw.map(cloneCommit);
      } finally {
        disposeRpcValue(raw);
      }
    },
  };
}

export class WorkerGitStorage implements GitStorage {
  constructor(private readonly binding: Artifacts) {}

  async createRepository(
    name: string,
    opts?: {
      description?: string;
      readOnly?: boolean;
      setDefaultBranch?: string;
    }
  ): Promise<CreatedRepository> {
    const created = await this.binding.create(name, opts);
    try {
      return cloneCreatedRepository(created);
    } finally {
      disposeRpcValue(created);
    }
  }

  async importRepository(
    name: string,
    input: ImportRepositoryInput
  ): Promise<CreatedRepository> {
    const created = await this.binding.import({
      source: input.source,
      target: {
        name,
        opts: { description: input.target.description },
      },
    });
    try {
      return cloneCreatedRepository(created);
    } finally {
      disposeRpcValue(created);
    }
  }

  async getRepositoryInfo(name: string): Promise<ArtifactsRepoInfo> {
    return this.withRepository(name, (repo) => repo.info());
  }

  async deleteRepository(name: string): Promise<boolean> {
    const deleted = await this.binding.delete(name);
    disposeRpcValue(deleted);
    return Boolean(deleted);
  }

  async withRepository<T>(
    name: string,
    fn: (repo: ArtifactsRepoLike) => Promise<T>
  ): Promise<T> {
    const repo = (await this.binding.get(name)) as DisposableRepo;
    try {
      return await fn(wrapRepositoryHandle(repo));
    } finally {
      disposeRpcValue(repo);
    }
  }

  async createToken(
    name: string,
    scope: "read" | "write",
    ttlSeconds: number
  ): Promise<ArtifactsToken> {
    return this.withRepository(name, (repo) =>
      repo.createToken(scope, ttlSeconds)
    );
  }

  async revokeToken(name: string, tokenOrId: string): Promise<boolean> {
    return this.withRepository(name, (repo) => repo.revokeToken(tokenOrId));
  }

  async listTokens(name: string): Promise<ArtifactsTokenInfo[]> {
    return this.withRepository(name, async (repo) => {
      const result = await repo.listTokens();
      return result.tokens;
    });
  }

  async readCommit(name: string, sha: string): Promise<ArtifactsCommit | null> {
    return this.withRepository(name, (repo) => repo.readCommit(sha));
  }

  async readTree(
    name: string,
    hash: string
  ): Promise<ArtifactsTreeEntry[] | null> {
    return this.withRepository(name, (repo) => repo.readTree(hash));
  }

  async readBlob(name: string, hash: string): Promise<Blob | null> {
    return this.withRepository(name, (repo) => repo.readBlob(hash));
  }

  async readFile(
    name: string,
    ref: string,
    path: string
  ): Promise<Blob | null> {
    return this.withRepository(name, (repo) => repo.readFile({ ref, path }));
  }

  async log(
    name: string,
    opts?: { ref?: string; limit?: number; offset?: number }
  ): Promise<ArtifactsCommit[]> {
    return this.withRepository(name, (repo) => repo.log(opts));
  }

  async listRefs(name: string): Promise<ServerRef[]> {
    const { info, token } = await this.withRepository(name, async (repo) => {
      const [repoInfo, readToken] = await Promise.all([
        repo.info(),
        repo.createToken("read", 60),
      ]);
      return { info: repoInfo, token: readToken };
    });
    try {
      const refs = await git.listServerRefs({
        http,
        url: info.remote,
        onAuth: () => ({
          username: "x",
          password: stripTokenExpiry(token.plaintext),
        }),
      });
      return refs
        .filter(
          (ref) =>
            ref.ref.startsWith("refs/heads/") ||
            ref.ref.startsWith("refs/tags/")
        )
        .map((ref) => ({ ref: ref.ref, oid: ref.oid }));
    } finally {
      await this.revokeToken(name, token.id).catch(() => false);
    }
  }

  async createRef(name: string, ref: string, sha: string): Promise<void> {
    await createRemoteRef(this, name, ref, sha);
  }

  async deleteRef(
    name: string,
    ref: string,
    expectedOldSha?: string
  ): Promise<void> {
    await deleteRemoteRef(this, name, ref, expectedOldSha);
  }

  async mergeBranches(
    name: string,
    input: MergeBranchesInput
  ): Promise<MergeBranchesResult> {
    return mergeRemoteBranches(this, name, input);
  }
}
