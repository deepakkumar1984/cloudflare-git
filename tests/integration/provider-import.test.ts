import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { importProxySessions, projectImports, projects } from "@db/schema";
import { IMPORT_TOKEN_PREFIX } from "@shared/constants";
import { createApp } from "@worker/app";
import { encodePktLine } from "@worker/services/git-direct-import";
import { createImportedProjectFromUrl } from "@worker/services/project-imports";
import {
  encryptProviderToken,
  importProxyAad,
} from "@worker/services/token-vault";
import {
  closeTestDatabase,
  getTestDatabase,
  resetDatabase,
} from "../helpers/db";

const origin = "http://localhost:5173";
let app: ReturnType<typeof createApp>;
let env: Env;

beforeEach(async () => {
  await resetDatabase();
  app = createApp();
  env = {
    DB: (await getTestDatabase()).d1,
    BETTER_AUTH_SECRET: "test-secret-".repeat(4),
    PROVIDER_TOKEN_KEY: "test-provider-key-".repeat(3),
    BETTER_AUTH_URL: origin,
    APP_URL: origin,
    ADMIN_EMAILS: "",
    ARTIFACTS_FAKE: "true",
    ARTIFACTS_NAMESPACE: "cloudflare-git",
    ENVIRONMENT: "development",
    GIT_PROVIDERS_FAKE: "true",
  } as unknown as Env;
});

afterAll(async () => {
  await closeTestDatabase();
});

interface CallOptions {
  method?: string;
  cookie?: string;
  body?: unknown;
}

async function call(path: string, options: CallOptions = {}) {
  const method = options.method ?? "GET";
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (method !== "GET" && method !== "HEAD") {
    headers.set("origin", origin);
  }
  const response = await app.request(
    `${origin}${path}`,
    {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    env
  );
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }
  return {
    status: response.status,
    text,
    json,
    cookie: response.headers.get("set-cookie")?.split(";")[0],
  };
}

async function signup(name: string, username: string) {
  const result = await call("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name,
      email: `${username}@example.com`,
      username,
      password: "correct-horse-battery-staple",
    },
  });
  if (result.status !== 200 || !result.cookie) {
    throw new Error(
      `Signup failed: ${result.status} ${JSON.stringify(result.json)}`
    );
  }
  return result.cookie;
}

function proxyTokenHash(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

describe("provider connections and repository imports", () => {
  it("imports public URLs without a token and uses stored tokens for private URLs", async () => {
    const cookie = await signup("URL Owner", "urlowner");

    const group = await call("/api/v1/groups", {
      method: "POST",
      cookie,
      body: {
        slug: "url-group",
        name: "URL Group",
        visibility: "private",
      },
    });
    expect(group.status).toBe(201);

    const publicImport = await call(
      "/api/v1/groups/url-group/projects/import/url",
      {
        method: "POST",
        cookie,
        body: {
          name: "Public Hello",
          slug: "public-hello",
          sourceUrl: "https://github.com/demo/hello-world",
          repositoryVisibility: "public",
          visibility: "private",
        },
      }
    );
    expect(publicImport.status).toBe(201);
    expect((publicImport.json!.import as { status: string }).status).toBe(
      "ready"
    );
    expect(
      (publicImport.json!.import as { repositoryPrivate: boolean })
        .repositoryPrivate
    ).toBe(false);

    const noConnections = await call("/api/v1/integrations", { cookie });
    expect(noConnections.json!.connections).toEqual([]);

    const publicRetry = await call(
      "/api/v1/groups/url-group/projects/public-hello/import/retry",
      { method: "POST", cookie, body: {} }
    );
    expect(publicRetry.status).toBe(202);
    expect((publicRetry.json!.import as { status: string }).status).toBe(
      "ready"
    );

    const privateDenied = await call(
      "/api/v1/groups/url-group/projects/import/url",
      {
        method: "POST",
        cookie,
        body: {
          name: "Private Denied",
          slug: "private-denied",
          sourceUrl: "https://github.com/demo/private-service",
          repositoryVisibility: "private",
        },
      }
    );
    expect(privateDenied.status).toBe(409);
    expect(privateDenied.text).toContain("Connect your GitHub account");

    const connect = await call("/api/v1/integrations/github/connect", {
      method: "POST",
      cookie,
      body: { token: "fake-token-123" },
    });
    expect(connect.status).toBe(201);

    const privateImport = await call(
      "/api/v1/groups/url-group/projects/import/url",
      {
        method: "POST",
        cookie,
        body: {
          name: "Private URL",
          slug: "private-url",
          sourceUrl: "https://github.com/demo/private-service.git",
          repositoryVisibility: "private",
        },
      }
    );
    expect(privateImport.status).toBe(201);
    expect((privateImport.json!.import as { status: string }).status).toBe(
      "ready"
    );
    expect(
      (privateImport.json!.import as { repositoryPrivate: boolean })
        .repositoryPrivate
    ).toBe(true);

    const privateRetry = await call(
      "/api/v1/groups/url-group/projects/private-url/import/retry",
      { method: "POST", cookie, body: {} }
    );
    expect(privateRetry.status).toBe(202);
    expect((privateRetry.json!.import as { status: string }).status).toBe(
      "ready"
    );
  });

  it("connects a provider, imports a private repo, and re-imports safely", async () => {
    const cookie = await signup("Import Owner", "importowner");
    const me = await call("/api/v1/me", { cookie });
    const ownerId = (me.json!.user as { id: string }).id;

    const group = await call("/api/v1/groups", {
      method: "POST",
      cookie,
      body: {
        slug: "import-group",
        name: "Import Group",
        description: "Import integration group",
        visibility: "private",
      },
    });
    expect(group.status).toBe(201);

    const connect = await call("/api/v1/integrations/github/connect", {
      method: "POST",
      cookie,
      body: { token: "fake-token-123" },
    });
    expect(connect.status).toBe(201);
    expect(connect.text).not.toContain("fake-token-123");
    expect((connect.json!.connection as { username: string }).username).toBe(
      "demo-github"
    );

    const connections = await call("/api/v1/integrations", { cookie });
    expect(connections.status).toBe(200);
    expect((connections.json!.connections as unknown[]).length).toBe(1);

    const repos = await call("/api/v1/integrations/github/repositories", {
      cookie,
    });
    expect(repos.status).toBe(200);
    expect(
      (repos.json!.repositories as Array<{ path: string }>).map(
        (repo) => repo.path
      )
    ).toEqual(["demo/hello-world", "demo/private-service"]);

    const imported = await call("/api/v1/groups/import-group/projects/import", {
      method: "POST",
      cookie,
      body: {
        name: "Private Service",
        slug: "private-service",
        description: "Imported from GitHub",
        visibility: "private",
        provider: "github",
        externalRepo: "demo/private-service",
      },
    });
    expect(imported.status).toBe(201);
    const importedProject = imported.json!.project as {
      id: string;
      slug: string;
      provisioningState: string;
      artifactsRemote: string | null;
    };
    expect(importedProject.provisioningState).toBe("ready");
    expect((imported.json!.import as { status: string }).status).toBe("ready");

    const projectBefore = await call(
      "/api/v1/groups/import-group/projects/private-service",
      { cookie }
    );
    expect(projectBefore.status).toBe(200);
    const projectBeforeBody = projectBefore.json!.project as {
      artifactsRemote: string;
    };
    expect(projectBefore.json!.latestImport).toMatchObject({
      status: "ready",
      provider: "github",
    });
    const oldRemote = projectBeforeBody.artifactsRemote;
    expect(oldRemote).toContain("fake-artifacts.local");

    const repository = await call(
      "/api/v1/groups/import-group/projects/private-service/repository",
      { cookie }
    );
    expect(repository.status).toBe(200);
    expect(
      (repository.json!.branches as Array<{ name: string }>)[0]?.name
    ).toBe("main");

    const seedBranch = await call(
      "/api/v1/groups/import-group/projects/private-service/repository/dev-seed",
      {
        method: "POST",
        cookie,
        body: { branch: "feature/local", baseBranch: "main" },
      }
    );
    expect(seedBranch.status).toBe(200);

    const mr = await call(
      "/api/v1/groups/import-group/projects/private-service/merge_requests",
      {
        method: "POST",
        cookie,
        body: {
          title: "Local work before re-import",
          sourceBranch: "feature/local",
          targetBranch: "main",
        },
      }
    );
    expect(mr.status).toBe(201);
    const iid = (mr.json!.mergeRequest as { iid: number }).iid;

    const reimport = await call(
      "/api/v1/groups/import-group/projects/private-service/import/retry",
      { method: "POST", cookie, body: {} }
    );
    expect(reimport.status).toBe(202);
    expect((reimport.json!.import as { status: string }).status).toBe("ready");

    const projectAfter = await call(
      "/api/v1/groups/import-group/projects/private-service",
      { cookie }
    );
    const newRemote = (
      projectAfter.json!.project as { artifactsRemote: string }
    ).artifactsRemote;
    expect(newRemote).not.toBe(oldRemote);

    const closedMr = await call(
      `/api/v1/groups/import-group/projects/private-service/merge_requests/${iid}`,
      { cookie }
    );
    expect(closedMr.status).toBe(200);
    expect((closedMr.json!.mergeRequest as { state: string }).state).toBe(
      "closed"
    );

    const afterRepository = await call(
      "/api/v1/groups/import-group/projects/private-service/repository",
      { cookie }
    );
    expect(
      (afterRepository.json!.branches as Array<{ name: string }>).map(
        (branch) => branch.name
      )
    ).toEqual(["main"]);

    const disconnect = await call("/api/v1/integrations/github", {
      method: "DELETE",
      cookie,
    });
    expect(disconnect.status).toBe(204);
    const afterDisconnect = await call("/api/v1/integrations", { cookie });
    expect(afterDisconnect.json!.connections).toEqual([]);

    const db = (await getTestDatabase()).db;
    const rawProxyToken =
      IMPORT_TOKEN_PREFIX +
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64url"
      );
    const [proxyImport] = await db
      .insert(projectImports)
      .values({
        projectId: importedProject.id,
        provider: "github",
        externalRepo: "demo/private-service",
        remoteUrl: "https://github.com/demo/private-service.git",
        status: "importing",
        artifactsRepoName: "p-proxytest",
        requestedBy: ownerId,
      })
      .returning();
    if (!proxyImport) throw new Error("Could not create proxy import");
    const providerKey = env.PROVIDER_TOKEN_KEY;
    if (!providerKey) throw new Error("PROVIDER_TOKEN_KEY missing");
    await db.insert(importProxySessions).values({
      tokenHash: proxyTokenHash(rawProxyToken),
      projectImportId: proxyImport.id,
      provider: "github",
      externalRepo: "demo/private-service",
      gitBaseUrl: "https://github.com",
      encryptedToken: await encryptProviderToken(
        providerKey,
        "ghp_private_token",
        importProxyAad(proxyImport.id, "github")
      ),
      expiresAt: new Date(Date.now() + 60_000),
    });

    const originalFetch = globalThis.fetch;
    const upstreamCalls: Array<{
      url: string;
      authorization: string | null;
    }> = [];
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      upstreamCalls.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return new Response("git refs", {
        status: 200,
        headers: {
          "content-type": "application/x-git-upload-pack-advertisement",
        },
      });
    }) as typeof fetch;

    try {
      const proxy = await call(
        `/api/v1/import-proxy/${rawProxyToken}/repo.git/info/refs?service=git-upload-pack`
      );
      expect(proxy.status).toBe(200);
      expect(proxy.text).toBe("git refs");
      expect(upstreamCalls).toHaveLength(1);
      expect(upstreamCalls[0]!.url).toBe(
        "https://github.com/demo/private-service.git/info/refs?service=git-upload-pack"
      );
      expect(upstreamCalls[0]!.authorization).toBe(
        `Basic ${Buffer.from("x-access-token:ghp_private_token").toString("base64")}`
      );

      const receivePack = await call(
        `/api/v1/import-proxy/${rawProxyToken}/repo.git/git-receive-pack`
      );
      expect(receivePack.status).toBe(404);
      expect(upstreamCalls).toHaveLength(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("transfers private repositories directly from localhost when real Artifacts is active", async () => {
    const cookie = await signup("Local Real Owner", "localreal");
    const group = await call("/api/v1/groups", {
      method: "POST",
      cookie,
      body: {
        slug: "local-real-group",
        name: "Local Real Group",
        visibility: "private",
      },
    });
    expect(group.status).toBe(201);

    const connect = await call("/api/v1/integrations/github/connect", {
      method: "POST",
      cookie,
      body: { token: "ghp_local_dev_token" },
    });
    expect(connect.status).toBe(201);

    const encoder = new TextEncoder();
    const flush = encoder.encode("0000");
    const commitSha = "1".repeat(40);
    const zeroSha = "0".repeat(40);
    const concat = (...parts: Uint8Array[]) => {
      const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
      let offset = 0;
      for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
      }
      return out;
    };

    const createdRepos = new Map<
      string,
      {
        name: string;
        description: string | null;
        defaultBranch: string;
        remote: string;
      }
    >();
    const revokedTokens: string[] = [];
    const importBindingCalls: unknown[] = [];

    env = {
      ...env,
      ARTIFACTS_FAKE: "false",
      ARTIFACTS: {
        async create(
          name: string,
          opts?: { description?: string; setDefaultBranch?: string }
        ) {
          const remote = `https://acct.artifacts.cloudflare.net/git/cloudflare-git/${name}.git`;
          const entry = {
            name,
            description: opts?.description ?? null,
            defaultBranch: opts?.setDefaultBranch ?? "main",
            remote,
          };
          createdRepos.set(name, entry);
          return {
            id: `art-${name}`,
            ...entry,
            token: "art_v2_x_initial?expires=9999999999",
          };
        },
        async import(params: unknown) {
          importBindingCalls.push(params);
          throw new Error(
            "Artifacts.import should not be called for localhost private import"
          );
        },
        async get(name: string) {
          const entry = createdRepos.get(name);
          if (!entry) {
            throw Object.assign(new Error("Not found"), { code: "NOT_FOUND" });
          }
          return {
            async info() {
              return {
                id: `art-${name}`,
                name: entry.name,
                description: entry.description,
                defaultBranch: entry.defaultBranch,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                lastPushAt: new Date().toISOString(),
                source: null,
                readOnly: false,
                remote: entry.remote,
              };
            },
            async revokeToken(tokenOrId: string) {
              revokedTokens.push(tokenOrId);
              return true;
            },
            async createToken() {
              return {
                id: "tok-list",
                plaintext: "art_v2_x_read?expires=9999999999",
                scope: "read" as const,
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
              };
            },
            async log() {
              return [];
            },
          };
        },
        async delete(name: string) {
          return createdRepos.delete(name);
        },
      } as unknown as Artifacts,
    };

    const originalFetch = globalThis.fetch;
    const fetchedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      fetchedUrls.push(url);

      if (
        url ===
        "https://github.com/demo/private-service.git/info/refs?service=git-upload-pack"
      ) {
        return new Response(
          concat(
            encodePktLine("# service=git-upload-pack\n"),
            flush,
            encodePktLine(
              `${commitSha} HEAD\0side-band-64k ofs-delta symref=HEAD:refs/heads/main\n`
            ),
            encodePktLine(`${commitSha} refs/heads/main\n`),
            flush
          ),
          { status: 200 }
        );
      }

      if (
        url === "https://github.com/demo/private-service.git/git-upload-pack"
      ) {
        const fakePack = concat(
          encoder.encode("PACK"),
          new Uint8Array([0, 0, 0, 2, 0, 0, 0, 0]),
          new Uint8Array(20).fill(0x55)
        );
        return new Response(
          concat(
            encodePktLine("NAK\n"),
            encodePktLine(concat(new Uint8Array([1]), fakePack)),
            flush
          ),
          { status: 200 }
        );
      }

      if (url.endsWith("/info/refs?service=git-receive-pack")) {
        return new Response(
          concat(
            encodePktLine("# service=git-receive-pack\n"),
            flush,
            encodePktLine(
              `${zeroSha} capabilities^{}\0report-status ofs-delta\n`
            ),
            flush
          ),
          { status: 200 }
        );
      }

      if (url.endsWith("/git-receive-pack")) {
        return new Response(
          concat(
            encodePktLine("unpack ok\n"),
            encodePktLine("ok refs/heads/main\n"),
            flush
          ),
          { status: 200 }
        );
      }

      if (url.endsWith("/info/refs?service=git-upload-pack")) {
        return new Response(
          concat(
            encodePktLine("# service=git-upload-pack\n"),
            flush,
            encodePktLine(`${commitSha} refs/heads/main\n`),
            flush
          ),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected fetch URL in test: ${url}`);
    }) as typeof fetch;

    try {
      const imported = await call(
        "/api/v1/groups/local-real-group/projects/import",
        {
          method: "POST",
          cookie,
          body: {
            name: "ozomg",
            slug: "ozomg",
            description: "",
            visibility: "private",
            depth: 1,
            provider: "github",
            externalRepo: "demo/private-service",
          },
        }
      );

      expect(imported.status).toBe(201);
      expect(importBindingCalls).toHaveLength(0);
      expect((imported.json!.import as { status: string }).status).toBe(
        "ready"
      );
      expect(
        (imported.json!.project as { provisioningState: string })
          .provisioningState
      ).toBe("ready");
      expect(revokedTokens).toContain("art_v2_x_initial?expires=9999999999");
      expect(fetchedUrls).toContain(
        "https://github.com/demo/private-service.git/git-upload-pack"
      );
      expect(fetchedUrls.some((url) => url.endsWith("/git-receive-pack"))).toBe(
        true
      );

      const db = (await getTestDatabase()).db;
      const sessions = await db.select().from(importProxySessions);
      expect(sessions).toHaveLength(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not leave an orphaned project row when import setup fails before creating a job", async () => {
    const cookie = await signup("Cleanup Owner", "cleanupowner");
    const me = await call("/api/v1/me", { cookie });
    const ownerId = (me.json!.user as { id: string }).id;
    const group = await call("/api/v1/groups", {
      method: "POST",
      cookie,
      body: {
        slug: "cleanup-group",
        name: "Cleanup Group",
        visibility: "private",
      },
    });
    expect(group.status).toBe(201);
    const groupId = (group.json!.group as { id: string }).id;

    const db = (await getTestDatabase()).db;
    await expect(
      createImportedProjectFromUrl(
        db,
        {} as never,
        env as never,
        ownerId,
        {
          groupId,
          name: "Orphan Check",
          slug: "orphan-check",
          description: "",
          visibility: "private",
          sourceUrl: "https://github.com/demo/private-service",
          repositoryVisibility: "private",
        },
        undefined,
        "http://localhost:5173/api/v1/groups/cleanup-group/projects/import/url"
      )
    ).rejects.toThrow("Connect your GitHub account");

    const leftovers = await db
      .select()
      .from(projects)
      .where(eq(projects.slug, "orphan-check"));
    expect(leftovers).toHaveLength(0);
  });
});
