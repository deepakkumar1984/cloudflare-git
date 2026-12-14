import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { projects, user } from "@db/schema";
import { createApp } from "@worker/app";
import { getFakeGitStorage } from "@worker/artifacts/fake-storage";
import {
  closeTestDatabase,
  getTestDatabase,
  resetDatabase,
} from "../helpers/db";

const origin = "http://localhost:5173";
const accountId = "0123456789abcdef0123456789abcdef";
const readArtifactsToken = "art_v1_readtoken0123456789abcdef012345";
const writeArtifactsToken = "art_v1_writetoken123456789abcdef012345";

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
  } as unknown as Env;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await closeTestDatabase();
});

async function call(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if ((init.method ?? "GET") !== "GET") headers.set("origin", origin);
  return app.request(`${origin}${path}`, { ...init, headers }, env);
}

async function createProject(): Promise<{
  cookie: string;
  repoName: string;
  remote: string;
}> {
  const signup = await call("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Proxy Owner",
      email: "proxy@example.com",
      username: "proxyowner",
      password: "correct-horse-battery-staple",
    }),
  });
  expect(signup.status).toBe(200);
  const cookie = signup.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toBeTruthy();

  const group = await call("/api/v1/groups", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookie! },
    body: JSON.stringify({
      slug: "proxy-group",
      name: "Proxy Group",
      description: "",
      visibility: "private",
    }),
  });
  expect(group.status).toBe(201);

  const created = await call("/api/v1/groups/proxy-group/projects", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookie! },
    body: JSON.stringify({
      slug: "proxy-project",
      name: "Proxy Project",
      visibility: "private",
    }),
  });
  expect(created.status).toBe(201);

  const { db } = await getTestDatabase();
  const [project] = await db.select().from(projects).limit(1);
  if (!project) throw new Error("Project was not created");
  const remote = `https://${accountId}.artifacts.cloudflare.net/git/cloudflare-git/${project.artifactsRepoName}.git`;
  await db
    .update(projects)
    .set({ artifactsRemote: remote })
    .where(eq(projects.id, project.id));
  return { cookie: cookie!, repoName: project.artifactsRepoName, remote };
}

function stubUpstream(
  handler: (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => Response | Promise<Response>
) {
  const mock = vi.fn(handler);
  vi.stubGlobal("fetch", mock);
  return mock;
}

function basicHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

async function signupUser(input: {
  name: string;
  email: string;
  username: string;
  password: string;
}) {
  const res = await call("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toBeTruthy();
  return cookie!;
}

async function addProjectMember(
  ownerCookie: string,
  identifier: string,
  role: "guest" | "reporter" | "developer" | "maintainer" | "owner"
) {
  const res = await call(
    "/api/v1/groups/proxy-group/projects/proxy-project/members",
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ identifier, role }),
    }
  );
  expect(res.status).toBe(201);
}

describe("Git smart-HTTP proxy", () => {
  it("forwards info/refs to the stored Artifacts remote", async () => {
    const { repoName, remote } = await createProject();
    const upstream = stubUpstream(
      () =>
        new Response("advertisement", {
          status: 200,
          headers: {
            "content-type": "application/x-git-upload-pack-advertisement",
            "cache-control": "private",
          },
        })
    );

    const response = await call(
      `/git/cloudflare-git/${repoName}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Bearer ${readArtifactsToken}`,
          cookie: "session=must-not-leak",
          "git-protocol": "version=2",
        },
      }
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("advertisement");
    expect(response.headers.get("content-type")).toBe(
      "application/x-git-upload-pack-advertisement"
    );
    expect(response.headers.get("cache-control")).toBe("no-store");

    expect(upstream).toHaveBeenCalledTimes(1);
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe(`${remote}/info/refs?service=git-upload-pack`);
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${readArtifactsToken}`);
    expect(headers.get("git-protocol")).toBe("version=2");
    expect(headers.get("cookie")).toBeNull();
  });

  it("streams push requests to git-receive-pack", async () => {
    const { repoName } = await createProject();
    const upstream = stubUpstream(async (_input, init) => {
      const body = await new Response(init?.body).text();
      return new Response(`received:${body}`, { status: 200 });
    });

    const response = await call(
      `/git/cloudflare-git/${repoName}.git/git-receive-pack`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${writeArtifactsToken}`,
          "content-type": "application/x-git-receive-pack-request",
          "content-length": "8",
        },
        body: "packfile",
      }
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("received:packfile");
    expect(upstream).toHaveBeenCalledTimes(1);
    const forwarded = new Headers(upstream.mock.calls[0]?.[1]?.headers);
    expect(forwarded.get("content-length")).toBe("8");
    expect(forwarded.get("cookie")).toBeNull();
  });

  it("requires an Artifacts token and does not leak unknown repositories on passthrough", async () => {
    const { repoName } = await createProject();
    const upstream = stubUpstream(
      () => new Response("unauthorized", { status: 401 })
    );

    const unauthenticated = await call(
      `/git/cloudflare-git/${repoName}.git/info/refs?service=git-upload-pack`
    );
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("www-authenticate")).toContain("Basic");

    const invalidBearer = await call(
      `/git/cloudflare-git/${repoName}.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: "Bearer not-an-artifacts-token" } }
    );
    expect(invalidBearer.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();

    // Missing repo and existing repo with rejected Artifacts token both return uniform 401.
    const unknown = await call(
      "/git/cloudflare-git/p-doesnotexist.git/info/refs?service=git-upload-pack",
      { headers: { authorization: `Bearer ${readArtifactsToken}` } }
    );
    expect(unknown.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();

    const existingRejected = await call(
      `/git/cloudflare-git/${repoName}.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${readArtifactsToken}` } }
    );
    expect(existingRejected.status).toBe(401);
    expect(await existingRejected.text()).toBe(await unknown.text());
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("only accepts Git smart-HTTP operations", async () => {
    const { repoName } = await createProject();
    const upstream = stubUpstream(() => new Response("unexpected"));

    const unsupported = await call(
      `/git/cloudflare-git/${repoName}.git/objects/info/packs`,
      { headers: { authorization: `Bearer ${readArtifactsToken}` } }
    );
    expect(unsupported.status).toBe(404);

    const wrongMethod = await call(
      `/git/cloudflare-git/${repoName}.git/info/refs?service=git-upload-pack`,
      {
        method: "PUT",
        headers: { authorization: `Bearer ${readArtifactsToken}` },
      }
    );
    expect(wrongMethod.status).toBe(405);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("exposes and proxies clean /<group>/<project>.git clone and push URLs", async () => {
    const { cookie, remote } = await createProject();

    const projectRes = await call(
      "/api/v1/groups/proxy-group/projects/proxy-project",
      { headers: { cookie } }
    );
    expect(projectRes.status).toBe(200);
    const projectJson = (await projectRes.json()) as {
      project: { artifactsRemote: string };
    };
    expect(projectJson.project.artifactsRemote).toBe(
      `${origin}/proxy-group/proxy-project.git`
    );

    const repoRes = await call(
      "/api/v1/groups/proxy-group/projects/proxy-project/repository",
      { headers: { cookie } }
    );
    expect(repoRes.status).toBe(200);
    const repoJson = (await repoRes.json()) as { remote: string };
    expect(repoJson.remote).toBe(`${origin}/proxy-group/proxy-project.git`);

    const credsRes = await call(
      "/api/v1/groups/proxy-group/projects/proxy-project/clone_credentials",
      {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ scope: "read" }),
      }
    );
    expect(credsRes.status).toBe(200);
    const credsJson = (await credsRes.json()) as { remote: string };
    expect(credsJson.remote).toBe(`${origin}/proxy-group/proxy-project.git`);

    const upstream = stubUpstream(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/git-receive-pack")) {
        const body = await new Response(init?.body).text();
        return new Response(`pushed:${body}`, { status: 200 });
      }
      return new Response("slug-advertisement", {
        status: 200,
        headers: {
          "content-type": "application/x-git-upload-pack-advertisement",
        },
      });
    });

    const infoRefs = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: `Bearer ${readArtifactsToken}`,
          cookie: "session=must-not-leak",
        },
      }
    );
    expect(infoRefs.status).toBe(200);
    expect(await infoRefs.text()).toBe("slug-advertisement");
    expect(String(upstream.mock.calls[0]?.[0])).toBe(
      `${remote}/info/refs?service=git-upload-pack`
    );
    expect(
      new Headers(upstream.mock.calls[0]?.[1]?.headers).get("cookie")
    ).toBeNull();

    const push = await call("/Proxy-Group/Proxy-Project.git/git-receive-pack", {
      method: "POST",
      headers: {
        authorization: `Bearer ${writeArtifactsToken}`,
        "content-type": "application/x-git-receive-pack-request",
      },
      body: "packdata",
    });
    expect(push.status).toBe(200);
    expect(await push.text()).toBe("pushed:packdata");
    expect(String(upstream.mock.calls[1]?.[0])).toBe(
      `${remote}/git-receive-pack`
    );

    const unauth = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack"
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("Basic");

    const missing = await call(
      "/proxy-group/no-such-project.git/info/refs?service=git-upload-pack",
      { headers: { authorization: `Bearer ${readArtifactsToken}` } }
    );
    expect(missing.status).toBe(401);
  });

  it("authenticates username/email + password over Basic auth and mints/revokes ephemeral Artifacts tokens", async () => {
    const { repoName, remote } = await createProject();
    const upstream = stubUpstream(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/git-receive-pack")) {
        const body = await new Response(init?.body).text();
        return new Response(`pushed:${body}`, { status: 200 });
      }
      return new Response("basic-advertisement", {
        status: 200,
        headers: {
          "content-type": "application/x-git-upload-pack-advertisement",
          "content-encoding": "gzip",
          "content-length": "999",
        },
      });
    });

    // Username + password for read (case-insensitive username)
    const fetchRes = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: basicHeader(
            "ProxyOwner",
            "correct-horse-battery-staple"
          ),
          "accept-encoding": "gzip, deflate",
        },
      }
    );
    expect(fetchRes.status).toBe(200);
    expect(await fetchRes.text()).toBe("basic-advertisement");
    expect(fetchRes.headers.get("content-encoding")).toBeNull();
    expect(fetchRes.headers.get("content-length")).toBeNull();

    const firstHeaders = new Headers(upstream.mock.calls[0]?.[1]?.headers);
    expect(String(upstream.mock.calls[0]?.[0])).toBe(
      `${remote}/info/refs?service=git-upload-pack`
    );
    expect(firstHeaders.get("authorization")).toMatch(/^Bearer art_v1_/);
    expect(firstHeaders.get("authorization")).not.toContain("correct-horse");
    expect(firstHeaders.get("accept-encoding")).toBeNull();

    // Email + password for write push
    const pushRes = await call(
      "/proxy-group/proxy-project.git/git-receive-pack",
      {
        method: "POST",
        headers: {
          authorization: basicHeader(
            "PROXY@example.com",
            "correct-horse-battery-staple"
          ),
          "content-type": "application/x-git-receive-pack-request",
        },
        body: "packdata",
      }
    );
    expect(pushRes.status).toBe(200);
    expect(await pushRes.text()).toBe("pushed:packdata");

    const pushHeaders = new Headers(upstream.mock.calls[1]?.[1]?.headers);
    expect(pushHeaders.get("authorization")).toMatch(/^Bearer art_v1_/);

    // Also works on the legacy /git/<namespace>/<repo>.git route
    const legacyRes = await call(
      `/git/cloudflare-git/${repoName}.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: basicHeader(
            "proxyowner",
            "correct-horse-battery-staple"
          ),
        },
      }
    );
    expect(legacyRes.status).toBe(200);
    expect(await legacyRes.text()).toBe("basic-advertisement");

    // Verify all ephemeral tokens were minted with matching scopes and revoked after streaming
    await Promise.resolve();
    const tokens = await getFakeGitStorage().listTokens(repoName);
    expect(tokens).toHaveLength(3);
    expect(tokens.map((t) => t.scope)).toEqual(["read", "write", "read"]);
    expect(tokens.every((t) => t.state === "revoked")).toBe(true);
  });

  it("supports passwords containing colons and UTF-8 characters", async () => {
    const { cookie } = await createProject();
    const specialPassword = "p@ss:word:with:colons-émoji-🔐";
    await signupUser({
      name: "Colon User",
      email: "colon@example.com",
      username: "colonuser",
      password: specialPassword,
    });
    await addProjectMember(cookie, "colonuser", "developer");

    const upstream = stubUpstream(() => new Response("ok", { status: 200 }));
    const res = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: basicHeader("colonuser", specialPassword),
        },
      }
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("rejects wrong passwords with 401 without calling Artifacts or leaking repo existence", async () => {
    await createProject();
    const upstream = stubUpstream(() => new Response("unexpected"));

    const wrongPass = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: basicHeader("proxyowner", "wrong-password-123"),
        },
      }
    );
    expect(wrongPass.status).toBe(401);
    expect(wrongPass.headers.get("www-authenticate")).toContain(
      'Basic realm="'
    );

    const unknownRepoWrongPass = await call(
      "/proxy-group/does-not-exist.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: basicHeader("proxyowner", "wrong-password-123"),
        },
      }
    );
    expect(unknownRepoWrongPass.status).toBe(401);

    const unknownUser = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: basicHeader("nobody", "some-password-123"),
        },
      }
    );
    expect(unknownUser.status).toBe(401);

    const malformed = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: "Basic not-valid-base64!!!",
        },
      }
    );
    expect(malformed.status).toBe(401);

    expect(upstream).not.toHaveBeenCalled();
  });

  it("enforces project roles, admin access, and archive state on Basic auth", async () => {
    const { cookie } = await createProject();
    const pw = "member-password-1234";

    await signupUser({
      name: "Outsider",
      email: "outsider@example.com",
      username: "outsider",
      password: pw,
    });
    await signupUser({
      name: "Guest",
      email: "guest@example.com",
      username: "guestuser",
      password: pw,
    });
    await signupUser({
      name: "Reporter",
      email: "reporter@example.com",
      username: "reporteruser",
      password: pw,
    });
    await signupUser({
      name: "Developer",
      email: "dev@example.com",
      username: "devuser",
      password: pw,
    });
    await signupUser({
      name: "Admin",
      email: "admin@example.com",
      username: "adminuser",
      password: pw,
    });

    await addProjectMember(cookie, "guestuser", "guest");
    await addProjectMember(cookie, "reporteruser", "reporter");
    await addProjectMember(cookie, "devuser", "developer");
    const { db } = await getTestDatabase();
    await db
      .update(user)
      .set({ isAdmin: true })
      .where(eq(user.username, "adminuser"));

    const upstream = stubUpstream(() => new Response("ok", { status: 200 }));

    // Outsider cannot see private repo -> 404
    const outsiderRes = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      { headers: { authorization: basicHeader("outsider", pw) } }
    );
    expect(outsiderRes.status).toBe(404);

    // Guest has project visibility but cannot read Git -> 403
    const guestRes = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      { headers: { authorization: basicHeader("guestuser", pw) } }
    );
    expect(guestRes.status).toBe(403);

    // Reporter can fetch but cannot push (blocked on both info/refs and git-receive-pack)
    const reporterFetch = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      { headers: { authorization: basicHeader("reporteruser", pw) } }
    );
    expect(reporterFetch.status).toBe(200);
    await reporterFetch.text();

    const reporterPushDiscovery = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-receive-pack",
      { headers: { authorization: basicHeader("reporteruser", pw) } }
    );
    expect(reporterPushDiscovery.status).toBe(403);

    const reporterPush = await call(
      "/proxy-group/proxy-project.git/git-receive-pack",
      {
        method: "POST",
        headers: { authorization: basicHeader("reporteruser", pw) },
        body: "pack",
      }
    );
    expect(reporterPush.status).toBe(403);

    // Developer can push
    const devPush = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-receive-pack",
      { headers: { authorization: basicHeader("devuser", pw) } }
    );
    expect(devPush.status).toBe(200);
    await devPush.text();

    // Admin bypasses membership and can push
    const adminPush = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-receive-pack",
      { headers: { authorization: basicHeader("adminuser", pw) } }
    );
    expect(adminPush.status).toBe(200);
    await adminPush.text();

    expect(upstream).toHaveBeenCalledTimes(3);

    // Archive project -> read still works, write is rejected with 403
    const archiveRes = await call(
      "/api/v1/groups/proxy-group/projects/proxy-project/archive",
      { method: "POST", headers: { cookie } }
    );
    expect(archiveRes.status).toBe(200);

    const archivedRead = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      { headers: { authorization: basicHeader("devuser", pw) } }
    );
    expect(archivedRead.status).toBe(200);
    await archivedRead.text();

    const archivedPush = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-receive-pack",
      { headers: { authorization: basicHeader("devuser", pw) } }
    );
    expect(archivedPush.status).toBe(403);
    expect(upstream).toHaveBeenCalledTimes(4);
  });

  it("keeps Basic Artifacts-token passthrough working alongside user passwords", async () => {
    const { cookie } = await createProject();
    const upstream = stubUpstream(() => new Response("ok", { status: 200 }));

    // Basic x:<valid Artifacts token> passes through
    const xBasic = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      { headers: { authorization: basicHeader("x", readArtifactsToken) } }
    );
    expect(xBasic.status).toBe(200);
    expect(
      new Headers(upstream.mock.calls[0]?.[1]?.headers).get("authorization")
    ).toBe(basicHeader("x", readArtifactsToken));

    // Basic x:<non-Artifacts string> is rejected with 401 without calling upstream
    const xBogus = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      { headers: { authorization: basicHeader("x", "not-a-valid-token") } }
    );
    expect(xBogus.status).toBe(401);
    expect(upstream).toHaveBeenCalledTimes(1);

    // Basic <username>:art_v1_...?expires=... forwards as Basic x:<secret> without expiry query
    const userToken = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: basicHeader(
            "proxyowner",
            "art_v1_0123456789abcdef0123456789abcdef?expires=9999999999"
          ),
        },
      }
    );
    expect(userToken.status).toBe(200);
    expect(
      new Headers(upstream.mock.calls[1]?.[1]?.headers).get("authorization")
    ).toBe(basicHeader("x", "art_v1_0123456789abcdef0123456789abcdef"));

    // Archived projects reject passthrough writes without calling upstream
    const archived = await call(
      "/api/v1/groups/proxy-group/projects/proxy-project/archive",
      { method: "POST", headers: { cookie } }
    );
    expect(archived.status).toBe(200);
    const archivedPush = await call(
      "/proxy-group/proxy-project.git/git-receive-pack",
      {
        method: "POST",
        headers: { authorization: `Bearer ${writeArtifactsToken}` },
        body: "pack",
      }
    );
    expect(archivedPush.status).toBe(401);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("rate-limits repeated failed passthrough token probes per IP", async () => {
    await createProject();
    const prodEnv = {
      ...env,
      ENVIRONMENT: undefined,
    } as unknown as Env;
    const upstream = stubUpstream(
      () => new Response("unauthorized", { status: 401 })
    );

    for (let i = 0; i < 30; i += 1) {
      const probe = await app.request(
        `${origin}/proxy-group/missing-${i}.git/info/refs?service=git-upload-pack`,
        {
          headers: {
            authorization: `Bearer ${readArtifactsToken}`,
            "cf-connecting-ip": "203.0.113.55",
          },
        },
        prodEnv
      );
      expect(probe.status).toBe(401);
    }

    const throttled = await app.request(
      `${origin}/proxy-group/proxy-project.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Bearer ${readArtifactsToken}`,
          "cf-connecting-ip": "203.0.113.55",
        },
      },
      prodEnv
    );
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThanOrEqual(
      1
    );
    expect(upstream).not.toHaveBeenCalled();
  });

  it("revokes the ephemeral token when the upstream fetch fails", async () => {
    const { repoName } = await createProject();
    stubUpstream(() => Promise.reject(new Error("network down")));

    const res = await call(
      "/proxy-group/proxy-project.git/info/refs?service=git-upload-pack",
      {
        headers: {
          authorization: basicHeader(
            "proxyowner",
            "correct-horse-battery-staple"
          ),
        },
      }
    );
    expect(res.status).toBe(502);
    const tokens = await getFakeGitStorage().listTokens(repoName);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.state).toBe("revoked");
  });

  it("rate-limits repeated failed Basic auth attempts without throttling valid requests", async () => {
    await createProject();
    const fakeStorage = getFakeGitStorage();
    const prodEnv = {
      ...env,
      ENVIRONMENT: undefined,
      ARTIFACTS: {
        get: async (name: string) => fakeStorage.repos.get(name),
      },
    } as unknown as Env;
    const upstream = stubUpstream(() => new Response("ok", { status: 200 }));

    // Valid requests well above the failure threshold never get throttled
    for (let i = 0; i < 12; i += 1) {
      const ok = await app.request(
        `${origin}/proxy-group/proxy-project.git/info/refs?service=git-upload-pack`,
        {
          headers: {
            authorization: basicHeader(
              "proxyowner",
              "correct-horse-battery-staple"
            ),
            "cf-connecting-ip": "203.0.113.10",
          },
        },
        prodEnv
      );
      expect(ok.status).toBe(200);
      await ok.text();
    }
    expect(upstream).toHaveBeenCalledTimes(12);

    // 10 failed attempts in production return 401; 11th returns 429
    for (let i = 0; i < 10; i += 1) {
      const fail = await app.request(
        `${origin}/proxy-group/proxy-project.git/info/refs?service=git-upload-pack`,
        {
          headers: {
            authorization: basicHeader("proxyowner", "bad-password-12345"),
            "cf-connecting-ip": "203.0.113.10",
          },
        },
        prodEnv
      );
      expect(fail.status).toBe(401);
    }

    const throttled = await app.request(
      `${origin}/proxy-group/proxy-project.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: basicHeader("proxyowner", "bad-password-12345"),
          "cf-connecting-ip": "203.0.113.10",
        },
      },
      prodEnv
    );
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThanOrEqual(
      1
    );
  });
});
