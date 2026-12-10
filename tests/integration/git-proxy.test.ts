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
import { projects } from "@db/schema";
import { createApp } from "@worker/app";
import {
  closeTestDatabase,
  getTestDatabase,
  resetDatabase,
} from "../helpers/db";

const origin = "http://localhost:5173";
const accountId = "0123456789abcdef0123456789abcdef";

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
          authorization: "Bearer art_test",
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
    expect(headers.get("authorization")).toBe("Bearer art_test");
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
          authorization: "Bearer art_write",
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

  it("requires an Artifacts token and rejects unknown repositories", async () => {
    const { repoName } = await createProject();
    const upstream = stubUpstream(() => new Response("unexpected"));

    const unauthenticated = await call(
      `/git/cloudflare-git/${repoName}.git/info/refs?service=git-upload-pack`
    );
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("www-authenticate")).toContain("Basic");

    const unknown = await call(
      "/git/cloudflare-git/p-doesnotexist.git/info/refs?service=git-upload-pack",
      { headers: { authorization: "Bearer art_test" } }
    );
    expect(unknown.status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("only accepts Git smart-HTTP operations", async () => {
    const { repoName } = await createProject();
    const upstream = stubUpstream(() => new Response("unexpected"));

    const unsupported = await call(
      `/git/cloudflare-git/${repoName}.git/objects/info/packs`,
      { headers: { authorization: "Bearer art_test" } }
    );
    expect(unsupported.status).toBe(404);

    const wrongMethod = await call(
      `/git/cloudflare-git/${repoName}.git/info/refs?service=git-upload-pack`,
      { method: "PUT", headers: { authorization: "Bearer art_test" } }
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
          authorization: "Bearer art_test",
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
        authorization: "Bearer art_write",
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
      { headers: { authorization: "Bearer art_test" } }
    );
    expect(missing.status).toBe(404);
  });
});
