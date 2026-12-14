import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appRateLimit,
  auditEvents,
  gitRefs,
  gitTokenGrants,
  groups,
  importProxySessions,
  issues,
  mergeRequests,
  notes,
  projectImports,
  projects,
  providerConnections,
  rateLimit,
  todos,
} from "@db/schema";
import {
  IMPORT_PROXY_MAX_UPLOAD_PACKS,
  IMPORT_TOKEN_PREFIX,
  MAX_RAW_FILE_BYTES,
} from "@shared/constants";
import { createApp } from "@worker/app";
import { useFakeArtifacts } from "@worker/artifacts";
import { getFakeGitStorage } from "@worker/artifacts/fake-storage";
import {
  checkRateLimit,
  consumeRateLimit,
  pruneRateLimits,
} from "@worker/lib/rate-limit";
import { syncPushEvent } from "@worker/services/git-sync";
import { optionalProviderConnectionToken } from "@worker/services/provider-connections";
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

async function call(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
    customEnv?: Env;
  } = {}
) {
  const method = options.method ?? "GET";
  const headers = new Headers(options.headers);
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
    options.customEnv ?? env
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
    headers: response.headers,
    text,
    json,
    cookie: response.headers.get("set-cookie")?.split(";")[0],
  };
}

async function signup(name: string, username: string, customEnv?: Env) {
  const result = await call("/api/auth/sign-up/email", {
    method: "POST",
    customEnv,
    body: {
      name,
      email: `${username}@example.com`,
      username,
      password: "correct-horse-battery-staple",
    },
  });
  if (result.status !== 200 || !result.cookie) {
    throw new Error(`Signup failed: ${result.status} ${result.text}`);
  }
  const me = await call("/api/v1/me", { cookie: result.cookie, customEnv });
  return {
    cookie: result.cookie,
    id: (me.json!.user as { id: string }).id,
  };
}

describe("security regressions (High, Medium & Low)", () => {
  it("H-2: ships SPA security headers in public/_headers and preserves sandbox CSP on /repository/raw in production", async () => {
    const headersFile = readFileSync("public/_headers", "utf8");
    expect(headersFile).toContain("Content-Security-Policy:");
    expect(headersFile).toContain("X-Frame-Options: DENY");
    expect(headersFile).toContain("Strict-Transport-Security:");
    expect(headersFile).toContain("X-Content-Type-Options: nosniff");

    const owner = await signup("Raw Owner", "rawowner");
    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "sec-raw", name: "Sec Raw", visibility: "private" },
    });
    await call("/api/v1/groups/sec-raw/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "app", name: "App", visibility: "private" },
    });
    await call("/api/v1/groups/sec-raw/projects/app/repository/dev-seed", {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });

    const prodOrigin = "https://git.example.com";
    const fakeStorage = getFakeGitStorage("cloudflare-git");
    const prodEnv = {
      ...env,
      ENVIRONMENT: undefined,
      APP_URL: prodOrigin,
      BETTER_AUTH_URL: prodOrigin,
      ARTIFACTS: {
        get: async (name: string) => fakeStorage.repos.get(name),
      },
    } as unknown as Env;
    expect(useFakeArtifacts(prodEnv)).toBe(false);

    // Production forces __Secure- cookie prefix regardless of request scheme.
    const prodSignIn = await app.request(
      `${prodOrigin}/api/auth/sign-in/email`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: prodOrigin,
        },
        body: JSON.stringify({
          email: "rawowner@example.com",
          password: "correct-horse-battery-staple",
        }),
      },
      prodEnv
    );
    expect(prodSignIn.status).toBe(200);
    const prodSetCookie = prodSignIn.headers.get("set-cookie") ?? "";
    expect(prodSetCookie).toContain("__Secure-better-auth.session_token=");
    expect(prodSetCookie).toContain("Secure");
    const prodCookie = prodSetCookie.split(";")[0]!;

    const raw = await app.request(
      `${prodOrigin}/api/v1/groups/sec-raw/projects/app/repository/raw?ref=main&path=README.md`,
      { headers: { cookie: prodCookie } },
      prodEnv
    );
    expect(raw.status).toBe(200);
    expect(raw.headers.get("content-security-policy")).toBe("sandbox");
    expect(raw.headers.get("content-type")).toBe("application/octet-stream");
    expect(raw.headers.get("content-disposition")).toContain("attachment;");
  });

  it("M-1, M-2, M-3: enforces issue move RBAC, hides confidential/code metadata from guests, and prevents comment impersonation/system note tampering", async () => {
    const owner = await signup("Sec Owner", "secowner");
    const dev = await signup("Sec Dev", "secdev");
    const reporter = await signup("Sec Reporter", "secreporter");
    const guest = await signup("Sec Guest", "secguest");

    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "sec-group", name: "Sec Group", visibility: "private" },
    });
    await call("/api/v1/integrations/github/connect", {
      method: "POST",
      cookie: owner.cookie,
      body: { token: "fake-token-123" },
    });
    const imported = await call("/api/v1/groups/sec-group/projects/import", {
      method: "POST",
      cookie: owner.cookie,
      body: {
        slug: "sec-proj",
        name: "Sec Proj",
        visibility: "private",
        provider: "github",
        externalRepo: "demo/private-service",
      },
    });
    expect(imported.status).toBe(201);
    const secProjectId = (imported.json!.project as { id: string }).id;

    const P = "/api/v1/groups/sec-group/projects/sec-proj";
    const mainSeed = await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });
    expect(mainSeed.status).toBe(200);
    const mainSha = mainSeed.json!.commit as string;
    const db = (await getTestDatabase()).db;
    await db
      .insert(gitRefs)
      .values({
        projectId: secProjectId,
        refName: "refs/tags/v0.1.0",
        refType: "tag",
        sha: mainSha,
        lastEventAt: new Date(),
        deletedAt: null,
      })
      .onConflictDoNothing();
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: { branch: "feature/secret", baseBranch: "main" },
    });

    for (const [identifier, role] of [
      ["secdev", "developer"],
      ["secreporter", "reporter"],
      ["secguest", "guest"],
    ] as const) {
      const res = await call(`${P}/members`, {
        method: "POST",
        cookie: owner.cookie,
        body: { identifier, role },
      });
      expect(res.status).toBe(201);
    }

    // Create label, milestone, public issue, confidential issue, release, and MR.
    const labelRes = await call(`${P}/labels`, {
      method: "POST",
      cookie: owner.cookie,
      body: { title: "security", color: "#cc2222" },
    });
    const labelId = (labelRes.json!.label as { id: string }).id;

    const msRes = await call(`${P}/milestones`, {
      method: "POST",
      cookie: owner.cookie,
      body: { title: "v1.0" },
    });
    const milestoneId = (msRes.json!.milestone as { id: string }).id;

    const pubIssue = await call(`${P}/issues`, {
      method: "POST",
      cookie: owner.cookie,
      body: { title: "Public bug", labelIds: [labelId], milestoneId },
    });
    const pubIid = (pubIssue.json!.issue as { iid: number }).iid;

    const confIssue = await call(`${P}/issues`, {
      method: "POST",
      cookie: owner.cookie,
      body: {
        title: "Confidential vuln",
        confidential: true,
        labelIds: [labelId],
        milestoneId,
      },
    });
    const confIid = (confIssue.json!.issue as { iid: number }).iid;

    // Mentioning guest on confidential issue must not create a todo for guest.
    const confComment = await call(`${P}/issues/${confIid}/notes`, {
      method: "POST",
      cookie: owner.cookie,
      body: { body: "cc @secguest confidential details" },
    });
    expect(confComment.status).toBe(201);

    const releaseRes = await call(`${P}/releases`, {
      method: "POST",
      cookie: owner.cookie,
      body: { tagName: "v0.1.0", title: "Release 0.1.0", description: "Notes" },
    });
    expect(releaseRes.status).toBe(201);

    const mrRes = await call(`${P}/merge_requests`, {
      method: "POST",
      cookie: owner.cookie,
      body: {
        title: "Secret MR feature",
        sourceBranch: "feature/secret",
        targetBranch: "main",
        reviewerIds: [dev.id],
      },
    });
    expect(mrRes.status).toBe(201);
    const mrIid = (mrRes.json!.mergeRequest as { iid: number }).iid;

    // M-1: Reporter cannot move someone else's issue on the board, developer can.
    const boardRes = await call(`${P}/boards`, { cookie: owner.cookie });
    const lists = boardRes.json!.lists as Array<{ id: string }>;
    const targetListId = lists[1]!.id;

    const reporterMoveOther = await call(`${P}/issues/${pubIid}/move`, {
      method: "POST",
      cookie: reporter.cookie,
      body: { boardListId: targetListId },
    });
    expect(reporterMoveOther.status).toBe(403);

    const devMoveOther = await call(`${P}/issues/${pubIid}/move`, {
      method: "POST",
      cookie: dev.cookie,
      body: { boardListId: targetListId },
    });
    expect(devMoveOther.status).toBe(200);

    // M-2: Confidential counts and code/import metadata hidden from guest.
    const guestProject = await call(P, { cookie: guest.cookie });
    expect(guestProject.status).toBe(200);
    expect(
      guestProject.json!.project as {
        openIssues: number;
        openMergeRequests: number;
        branches: number;
        artifactsRemote: string | null;
      }
    ).toMatchObject({
      openIssues: 1,
      openMergeRequests: 0,
      branches: 0,
      artifactsRemote: null,
    });
    expect(guestProject.json!.latestImport).toBeNull();

    const guestLabels = await call(`${P}/labels`, { cookie: guest.cookie });
    const secLabel = (
      guestLabels.json!.labels as Array<{ title: string; openIssues: number }>
    ).find((l) => l.title === "security");
    expect(secLabel?.openIssues).toBe(1);

    const guestMilestones = await call(`${P}/milestones`, {
      cookie: guest.cookie,
    });
    expect(
      (
        guestMilestones.json!.milestones as Array<{
          stats: { total: number; open: number };
        }>
      )[0]?.stats
    ).toMatchObject({ total: 1, open: 1 });

    expect((await call(`${P}/import`, { cookie: guest.cookie })).status).toBe(
      403
    );
    expect(
      (await call(`${P}/merge_requests`, { cookie: guest.cookie })).status
    ).toBe(403);
    expect(
      (await call(`${P}/merge_requests/${mrIid}`, { cookie: guest.cookie }))
        .status
    ).toBe(403);
    expect(
      (
        await call(`${P}/merge_requests/${mrIid}/notes`, {
          cookie: guest.cookie,
        })
      ).status
    ).toBe(403);

    const guestSearch = await call("/api/v1/search?q=Secret", {
      cookie: guest.cookie,
    });
    expect(guestSearch.json!.mergeRequests).toEqual([]);

    const guestReleases = await call(`${P}/releases`, { cookie: guest.cookie });
    expect(guestReleases.status).toBe(200);
    expect(
      (
        guestReleases.json!.releases as Array<{
          tag: { sha: string | null };
        }>
      )[0]?.tag.sha
    ).toBeNull();

    const guestTodos = await call("/api/v1/todos", { cookie: guest.cookie });
    expect(guestTodos.json!.pendingCount).toBe(0);

    // Downgrading dev -> guest hides pending MR review requests & MR to-dos.
    expect(
      (
        await call(`${P}/members/${dev.id}`, {
          method: "PATCH",
          cookie: owner.cookie,
          body: { role: "guest" },
        })
      ).status
    ).toBe(200);
    const downgradedDash = await call("/api/v1/dashboard", {
      cookie: dev.cookie,
    });
    expect(downgradedDash.json!.reviewRequests).toEqual([]);
    const downgradedTodos = await call("/api/v1/todos", { cookie: dev.cookie });
    expect(downgradedTodos.json!.pendingCount).toBe(0);

    // M-3: Maintainer/owner cannot edit another user's comment, nor edit/delete system notes.
    const guestNote = await call(`${P}/issues/${pubIid}/notes`, {
      method: "POST",
      cookie: guest.cookie,
      body: { body: "Original guest comment" },
    });
    expect(guestNote.status).toBe(201);
    const guestNoteId = (guestNote.json!.note as { id: string }).id;

    const ownerImpersonate = await call(
      `${P}/issues/${pubIid}/notes/${guestNoteId}`,
      {
        method: "PATCH",
        cookie: owner.cookie,
        body: { body: "Forged words" },
      }
    );
    expect(ownerImpersonate.status).toBe(403);

    // Author can still edit their own comment.
    const guestSelfEdit = await call(
      `${P}/issues/${pubIid}/notes/${guestNoteId}`,
      {
        method: "PATCH",
        cookie: guest.cookie,
        body: { body: "Edited by author" },
      }
    );
    expect(guestSelfEdit.status).toBe(200);

    // Owner can still delete another user's regular comment.
    const ownerDeleteRegular = await call(
      `${P}/issues/${pubIid}/notes/${guestNoteId}`,
      { method: "DELETE", cookie: owner.cookie }
    );
    expect(ownerDeleteRegular.status).toBe(204);

    // System note created on merge cannot be edited or deleted even by owner.
    const markMerged = await call(`${P}/merge_requests/${mrIid}/mark_merged`, {
      method: "POST",
      cookie: owner.cookie,
    });
    expect(markMerged.status).toBe(200);
    const mrNotes = await call(`${P}/merge_requests/${mrIid}/notes`, {
      cookie: owner.cookie,
    });
    const sysNote = (
      mrNotes.json!.notes as Array<{ id: string; system: boolean }>
    ).find((n) => n.system);
    expect(sysNote).toBeTruthy();

    expect(
      (
        await call(`${P}/merge_requests/${mrIid}/notes/${sysNote!.id}`, {
          method: "PATCH",
          cookie: owner.cookie,
          body: { body: "Tampered history" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await call(`${P}/merge_requests/${mrIid}/notes/${sysNote!.id}`, {
          method: "DELETE",
          cookie: owner.cookie,
        })
      ).status
    ).toBe(403);
  });

  it("M-4 & M-5: import-proxy avoids per-token rate_limit bloat, caps upload-packs, and prunes stale rate limits", async () => {
    const owner = await signup("Proxy Sec", "proxysec");
    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "psec", name: "PSec", visibility: "private" },
    });
    const projRes = await call("/api/v1/groups/psec/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "repo", name: "Repo", visibility: "private" },
    });
    const projectId = (projRes.json!.project as { id: string }).id;

    const { db } = await getTestDatabase();
    // 5 random bogus tokens must only create ONE IP-keyed rate_limit row, not 5 per-token rows.
    for (let i = 0; i < 5; i += 1) {
      const bogus =
        IMPORT_TOKEN_PREFIX +
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          "base64url"
        );
      const res = await call(
        `/api/v1/import-proxy/${bogus}/repo.git/info/refs?service=git-upload-pack`,
        { headers: { "cf-connecting-ip": "198.51.100.7" } }
      );
      expect(res.status).toBe(404);
    }
    const rlRows = await db.select().from(appRateLimit);
    const importProxyRows = rlRows.filter((row) =>
      row.key.startsWith("app:import-proxy")
    );
    expect(importProxyRows).toHaveLength(1);
    expect(importProxyRows[0]!.key).toBe("app:import-proxy-ip:198.51.100.7");

    // Valid proxy session is capped at IMPORT_PROXY_MAX_UPLOAD_PACKS and revoked when exceeded.
    const rawToken =
      IMPORT_TOKEN_PREFIX +
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64url"
      );
    const [imp] = await db
      .insert(projectImports)
      .values({
        projectId,
        provider: "github",
        externalRepo: "demo/private-service",
        remoteUrl: "https://github.com/demo/private-service.git",
        status: "importing",
        artifactsRepoName: "p-limitcheck",
        requestedBy: owner.id,
      })
      .returning();
    await db.insert(importProxySessions).values({
      tokenHash: createHash("sha256").update(rawToken).digest("hex"),
      projectImportId: imp!.id,
      provider: "github",
      externalRepo: "demo/private-service",
      gitBaseUrl: "https://github.com",
      encryptedToken: await encryptProviderToken(
        env.PROVIDER_TOKEN_KEY!,
        "ghp_secret",
        importProxyAad(imp!.id, "github")
      ),
      expiresAt: new Date(Date.now() + 60_000),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("pack-ok", { status: 200 }))
    );
    try {
      for (let i = 0; i < IMPORT_PROXY_MAX_UPLOAD_PACKS; i += 1) {
        const res = await call(
          `/api/v1/import-proxy/${rawToken}/repo.git/git-upload-pack`,
          { method: "POST", body: { want: "abc" } }
        );
        expect(res.status).toBe(200);
      }
      const blocked = await call(
        `/api/v1/import-proxy/${rawToken}/repo.git/git-upload-pack`,
        { method: "POST", body: { want: "abc" } }
      );
      expect(blocked.status).toBe(429);

      // Session is revoked after breach; subsequent info/refs returns 404.
      const afterRevoke = await call(
        `/api/v1/import-proxy/${rawToken}/repo.git/info/refs?service=git-upload-pack`
      );
      expect(afterRevoke.status).toBe(404);
    } finally {
      vi.unstubAllGlobals();
    }

    // pruneRateLimits removes expired app buckets and stale Better Auth buckets while preserving fresh ones.
    await db.insert(appRateLimit).values([
      {
        id: crypto.randomUUID(),
        key: "app:expired-bucket",
        count: 5,
        lastRequest: Date.now() - 120_000,
        expiresAt: Date.now() - 1_000,
      },
      {
        id: crypto.randomUUID(),
        key: "app:fresh-bucket",
        count: 2,
        lastRequest: Date.now(),
        expiresAt: Date.now() + 600_000,
      },
    ]);
    await db.insert(rateLimit).values({
      id: crypto.randomUUID(),
      key: "auth:stale-bucket",
      count: 5,
      lastRequest: Date.now() - 48 * 60 * 60 * 1_000,
    });
    await pruneRateLimits(db, 24 * 60 * 60 * 1_000);
    expect(
      await db
        .select()
        .from(appRateLimit)
        .where(eq(appRateLimit.key, "app:expired-bucket"))
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(appRateLimit)
        .where(eq(appRateLimit.key, "app:fresh-bucket"))
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(rateLimit)
        .where(eq(rateLimit.key, "auth:stale-bucket"))
    ).toHaveLength(0);
  });

  it("M-5: handles >100 issues on boards, >100 mentions, >100 tags, >60 projects on dashboard/search/todos, and caps raw download size", async () => {
    const owner = await signup("Scale Owner", "scaleowner");
    const groupRes = await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "scale-grp", name: "Scale Group", visibility: "private" },
    });
    const groupId = (groupRes.json!.group as { id: string }).id;

    const projRes = await call("/api/v1/groups/scale-grp/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "main-proj", name: "Main Proj", visibility: "private" },
    });
    const mainProjectId = (projRes.json!.project as { id: string }).id;
    const P = "/api/v1/groups/scale-grp/projects/main-proj";
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });

    const { db } = await getTestDatabase();

    // Seed 105 open issues directly in D1 -> GET /boards must not hit D1 100-param limit.
    for (let i = 1; i <= 105; i += 1) {
      await db.insert(issues).values({
        projectId: mainProjectId,
        iid: i,
        title: `Bulk issue ${i}`,
        authorId: owner.id,
      });
    }
    const board = await call(`${P}/boards`, { cookie: owner.cookie });
    expect(board.status).toBe(200);

    // Comment with 110 distinct @mentions must not crash D1.
    const mentionsBody = Array.from(
      { length: 110 },
      (_, idx) => `@mentionuser${idx}`
    ).join(" ");
    const comment = await call(`${P}/issues/1/notes`, {
      method: "POST",
      cookie: owner.cookie,
      body: { body: mentionsBody },
    });
    expect(comment.status).toBe(201);

    // Seed 105 tags directly in D1 -> GET /repository/tags & /releases must not crash D1.
    for (let i = 0; i < 105; i += 1) {
      await db.insert(gitRefs).values({
        projectId: mainProjectId,
        refName: `refs/tags/v0.0.${i}`,
        refType: "tag",
        sha: i.toString(16).padStart(40, "a"),
      });
    }
    const tags = await call(`${P}/repository/tags`, { cookie: owner.cookie });
    expect(tags.status).toBe(200);
    expect((tags.json!.tags as unknown[]).length).toBeGreaterThanOrEqual(105);
    const rels = await call(`${P}/releases`, { cookie: owner.cookie });
    expect(rels.status).toBe(200);

    // Seed 65 additional projects in the group -> dashboard, search, todos must stay under D1 param cap.
    for (let i = 0; i < 65; i += 1) {
      const pid = crypto.randomUUID();
      await db.insert(projects).values({
        id: pid,
        groupId,
        slug: `extra-${i}`,
        name: `Extra Project ${i}`,
        visibility: "private",
        artifactsNamespace: "cloudflare-git",
        artifactsRepoName: `p-extra${i}`,
        provisioningState: "ready",
        createdBy: owner.id,
      });
    }
    await db.insert(todos).values({
      userId: owner.id,
      projectId: mainProjectId,
      actorId: owner.id,
      action: "assigned",
      targetType: "issue",
      targetId: "dummy",
      targetIid: 1,
    });

    expect(
      (await call("/api/v1/dashboard", { cookie: owner.cookie })).status
    ).toBe(200);
    expect(
      (await call("/api/v1/search?q=Extra", { cookie: owner.cookie })).status
    ).toBe(200);
    expect((await call("/api/v1/todos", { cookie: owner.cookie })).status).toBe(
      200
    );
    expect(
      (await call("/api/v1/todos/count", { cookie: owner.cookie })).status
    ).toBe(200);

    // Oversized raw file returns 413.
    const [projRow] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, mainProjectId));
    const fake = getFakeGitStorage("cloudflare-git");
    const repo = fake.repos.get(projRow!.artifactsRepoName)!;
    const hugeBlob = new Blob([new Uint8Array(MAX_RAW_FILE_BYTES + 1)]);
    const origReadFile = repo.readFile.bind(repo);
    repo.readFile = async (args) =>
      args.path === "README.md" ? hugeBlob : origReadFile(args);
    const hugeRes = await call(`${P}/repository/raw?ref=main&path=README.md`, {
      cookie: owner.cookie,
    });
    expect(hugeRes.status).toBe(413);
  });

  it("L-1, L-2, L-3: blocks closed-signup username enumeration, rejects external avatar URLs, and enforces group visibility on read", async () => {
    const owner = await signup("Low Owner", "lowowner");
    const outsider = await signup("Low Outsider", "lowoutsider");

    // L-1: In production with closed signup, unauthenticated username probe returns 403.
    const prodOrigin = "https://git.example.com";
    const prodEnv = {
      ...env,
      ENVIRONMENT: undefined,
      ALLOW_PUBLIC_SIGNUP: "false",
      APP_URL: prodOrigin,
      BETTER_AUTH_URL: prodOrigin,
    } as unknown as Env;
    const unauthProbe = await app.request(
      `${prodOrigin}/api/auth/is-username-available`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: prodOrigin },
        body: JSON.stringify({ username: "lowowner" }),
      },
      prodEnv
    );
    expect(unauthProbe.status).toBe(403);

    const prodSignIn = await app.request(
      `${prodOrigin}/api/auth/sign-in/email`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: prodOrigin },
        body: JSON.stringify({
          email: "lowowner@example.com",
          password: "correct-horse-battery-staple",
        }),
      },
      prodEnv
    );
    const prodCookie = prodSignIn.headers.get("set-cookie")!.split(";")[0]!;
    const authProbe = await app.request(
      `${prodOrigin}/api/auth/is-username-available`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: prodOrigin,
          cookie: prodCookie,
        },
        body: JSON.stringify({ username: "lowowner" }),
      },
      prodEnv
    );
    expect(authProbe.status).toBe(200);

    // L-2: External avatar URLs rejected on both sign-up and profile update.
    const badSignup = await call("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        name: "Bad Avatar",
        email: "badavatar@example.com",
        username: "badavatar",
        password: "correct-horse-battery-staple",
        image: "https://tracker.evil.example/pixel.png",
      },
    });
    expect(badSignup.status).toBe(400);

    const badUpdate = await call("/api/auth/update-user", {
      method: "POST",
      cookie: owner.cookie,
      body: {
        name: "Low Owner",
        image: "https://tracker.evil.example/pixel.png",
      },
    });
    expect(badUpdate.status).toBe(400);

    const okUpdate = await call("/api/auth/update-user", {
      method: "POST",
      cookie: owner.cookie,
      body: { name: "Low Owner Updated" },
    });
    expect(okUpdate.status).toBe(200);

    // L-3: Internal project inside a private group (simulated TOCTOU) is hidden on API and Git proxy.
    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "priv-grp", name: "Private Group", visibility: "private" },
    });
    const createdProj = await call("/api/v1/groups/priv-grp/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "toctou-proj", name: "TOCTOU Proj", visibility: "private" },
    });
    const projId = (createdProj.json!.project as { id: string }).id;
    const db = (await getTestDatabase()).db;
    // Simulate a TOCTOU race leaving project visibility = internal under a private group.
    await db
      .update(projects)
      .set({
        visibility: "internal",
        artifactsRemote:
          "https://artifacts.cloudflare.net/git/cloudflare-git/p-toctou.git",
        artifactsRepoName: "p-toctou",
      })
      .where(eq(projects.id, projId));
    await db
      .update(groups)
      .set({ visibility: "private" })
      .where(eq(groups.slug, "priv-grp"));

    const apiRead = await call("/api/v1/groups/priv-grp/projects/toctou-proj", {
      cookie: outsider.cookie,
    });
    expect(apiRead.status).toBe(404);

    const gitRead = await app.request(
      `${origin}/priv-grp/toctou-proj.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa("lowoutsider:correct-horse-battery-staple")}`,
        },
      },
      env
    );
    expect(gitRead.status).toBe(404);
  });

  it("L-4 & L-5: enforces MR author reviewer check and branch-only refs, scopes branch owner emails, audits/throttles git Basic auth, and revokes git tokens on password change", async () => {
    const owner = await signup("Audit Owner", "auditowner");
    const dev = await signup("Audit Dev", "auditdev");
    const nonMember = await signup("Secret Outsider", "secretoutsider");

    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "l45-grp", name: "L45 Group", visibility: "private" },
    });
    const createdProj = await call("/api/v1/groups/l45-grp/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "l45-proj", name: "L45 Proj", visibility: "private" },
    });
    const projectId = (createdProj.json!.project as { id: string }).id;
    const P = "/api/v1/groups/l45-grp/projects/l45-proj";

    const mainSeed = await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });
    const mainSha = mainSeed.json!.commit as string;
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: { branch: "feat/l45", baseBranch: "main" },
    });
    await call(`${P}/members`, {
      method: "POST",
      cookie: owner.cookie,
      body: { identifier: "auditdev", role: "developer" },
    });

    // L-4: Reject raw commit SHA and tag names as MR branches.
    const shaMr = await call(`${P}/merge_requests`, {
      method: "POST",
      cookie: dev.cookie,
      body: { title: "SHA MR", sourceBranch: mainSha, targetBranch: "main" },
    });
    expect(shaMr.status).toBe(400);

    const tagMr = await call(`${P}/merge_requests`, {
      method: "POST",
      cookie: dev.cookie,
      body: { title: "Tag MR", sourceBranch: "v0.1.0", targetBranch: "main" },
    });
    expect(tagMr.status).toBe(400);

    // Dev opens an MR; maintainer cannot assign dev (original author) as reviewer,
    // but maintainer CAN assign themselves as reviewer.
    const validMr = await call(`${P}/merge_requests`, {
      method: "POST",
      cookie: dev.cookie,
      body: {
        title: "Real MR",
        sourceBranch: "feat/l45",
        targetBranch: "main",
      },
    });
    expect(validMr.status).toBe(201);
    const mrIid = (validMr.json!.mergeRequest as { iid: number }).iid;

    const assignAuthorAsReviewer = await call(`${P}/merge_requests/${mrIid}`, {
      method: "PATCH",
      cookie: owner.cookie,
      body: { reviewerIds: [dev.id] },
    });
    expect(assignAuthorAsReviewer.status).toBe(400);

    const assignMaintainerAsReviewer = await call(
      `${P}/merge_requests/${mrIid}`,
      {
        method: "PATCH",
        cookie: owner.cookie,
        body: { reviewerIds: [owner.id] },
      }
    );
    expect(assignMaintainerAsReviewer.status).toBe(200);

    // L-5: Commit author email lookup in getBranches() must not reveal non-member accounts.
    const db = (await getTestDatabase()).db;
    const [projRow] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId));
    const fake = getFakeGitStorage("cloudflare-git");
    const nonMemberCommit = fake.seedCommit(projRow!.artifactsRepoName, {
      branch: "probe/email",
      parentSha: mainSha,
      message: "Forged author probe",
      author: {
        name: "Probe",
        email: "secretoutsider@example.com",
      },
      files: { "probe.txt": "hello\n" },
    });
    await db.insert(gitRefs).values({
      projectId,
      refName: "refs/heads/probe/email",
      refType: "branch",
      sha: nonMemberCommit.hash,
      lastEventAt: new Date(),
      deletedAt: null,
    });
    const branchesRes = await call(`${P}/repository/branches`, {
      cookie: owner.cookie,
    });
    expect(branchesRes.status).toBe(200);
    const probeBranch = (
      branchesRes.json!.branches as Array<{
        name: string;
        owner: { id: string } | null;
      }>
    ).find((b) => b.name === "probe/email");
    expect(probeBranch).toBeTruthy();
    expect(probeBranch!.owner).toBeNull();
    expect(nonMember.id).toBeTruthy();

    // L-5: Password change revokes active git_token_grants for that user.
    const creds = await call(`${P}/clone_credentials`, {
      method: "POST",
      cookie: dev.cookie,
      body: { scope: "write" },
    });
    expect(creds.status).toBe(200);
    const beforeChange = await db
      .select()
      .from(gitTokenGrants)
      .where(eq(gitTokenGrants.userId, dev.id));
    expect(beforeChange.some((g) => g.revokedAt === null)).toBe(true);

    const pwChange = await call("/api/auth/change-password", {
      method: "POST",
      cookie: dev.cookie,
      body: {
        currentPassword: "correct-horse-battery-staple",
        newPassword: "new-correct-horse-battery-staple",
        revokeOtherSessions: true,
      },
    });
    expect(pwChange.status).toBe(200);
    const afterChange = await db
      .select()
      .from(gitTokenGrants)
      .where(eq(gitTokenGrants.userId, dev.id));
    expect(afterChange.every((g) => g.revokedAt !== null)).toBe(true);

    // L-5: Git Basic-auth proxy writes an audit log entry and enforces IP-independent account throttling.
    await db
      .update(projects)
      .set({
        artifactsRemote: `https://artifacts.cloudflare.net/git/cloudflare-git/${projRow!.artifactsRepoName}.git`,
      })
      .where(eq(projects.id, projectId));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("0000", { status: 200 }))
    );
    try {
      const okGit = await app.request(
        `${origin}/l45-grp/l45-proj.git/info/refs?service=git-upload-pack`,
        {
          headers: {
            authorization: `Basic ${btoa("auditowner:correct-horse-battery-staple")}`,
            "cf-connecting-ip": "198.51.100.10",
          },
        },
        env
      );
      expect(okGit.status).toBe(200);
      await okGit.text();
    } finally {
      vi.unstubAllGlobals();
    }
    const gitAudits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "git_proxy.ephemeral_token_issued"));
    expect(gitAudits.length).toBeGreaterThanOrEqual(1);
    expect(gitAudits[0]!.actorId).toBe(owner.id);

    // Distributed spraying against one account across distinct IPs triggers 429 in production.
    const prodEnv = {
      ...env,
      ENVIRONMENT: undefined,
      APP_URL: "https://git.example.com",
      BETTER_AUTH_URL: "https://git.example.com",
    } as unknown as Env;
    for (let i = 0; i < 20; i += 1) {
      const failRes = await app.request(
        `https://git.example.com/l45-grp/l45-proj.git/info/refs?service=git-upload-pack`,
        {
          headers: {
            authorization: `Basic ${btoa("auditowner:wrong-password")}`,
            "cf-connecting-ip": `203.0.113.${i + 1}`,
          },
        },
        prodEnv
      );
      expect(failRes.status).toBe(401);
    }
    const sprayed = await app.request(
      `https://git.example.com/l45-grp/l45-proj.git/info/refs?service=git-upload-pack`,
      {
        headers: {
          authorization: `Basic ${btoa("auditowner:wrong-password")}`,
          "cf-connecting-ip": "203.0.113.250",
        },
      },
      prodEnv
    );
    expect(sprayed.status).toBe(429);
  });
});

describe("security regressions — pass 2", () => {
  it("P2-H1: isolates app rate-limit counters from Better Auth rate_limit table pruning", async () => {
    const { db } = await getTestDatabase();
    for (let i = 0; i < 3; i += 1) {
      const decision = await consumeRateLimit(
        db,
        "p2h1-long-window",
        3,
        10 * 60 * 1_000
      );
      expect(decision.allowed).toBe(true);
    }
    expect(
      (await checkRateLimit(db, "p2h1-long-window", 3, 10 * 60 * 1_000)).allowed
    ).toBe(false);

    // Simulate Better Auth's 60s pruner wiping the shared rate_limit table.
    await db.delete(rateLimit);

    expect(
      (await checkRateLimit(db, "p2h1-long-window", 3, 10 * 60 * 1_000)).allowed
    ).toBe(false);
    const rows = await db
      .select()
      .from(appRateLimit)
      .where(eq(appRateLimit.key, "app:p2h1-long-window"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(3);
  });

  it("P2-H2 & P2-L5: blocks non-admin member email lookup/exposure and audits role updates", async () => {
    const adminEnv = {
      ...env,
      ADMIN_EMAILS: "p2admin@example.com",
    } as unknown as Env;
    const admin = await signup("Site Admin", "p2admin", adminEnv);
    const nonAdminOwner = await signup("Group Owner", "p2owner");
    const victim = await signup("Victim User", "p2victim");
    const emailTarget = await signup("Email Target", "p2target");

    await call("/api/v1/groups", {
      method: "POST",
      cookie: nonAdminOwner.cookie,
      body: { slug: "p2-grp", name: "P2 Group", visibility: "private" },
    });
    await call("/api/v1/groups/p2-grp/projects", {
      method: "POST",
      cookie: nonAdminOwner.cookie,
      body: { slug: "p2-proj", name: "P2 Proj", visibility: "private" },
    });

    // Non-admin group/project owners cannot probe or harvest emails via member endpoints.
    const groupEmailAdd = await call("/api/v1/groups/p2-grp/members", {
      method: "POST",
      cookie: nonAdminOwner.cookie,
      body: { identifier: "p2victim@example.com", role: "guest" },
    });
    expect(groupEmailAdd.status).toBe(400);

    const projectEmailAdd = await call(
      "/api/v1/groups/p2-grp/projects/p2-proj/members",
      {
        method: "POST",
        cookie: nonAdminOwner.cookie,
        body: { identifier: "p2victim@example.com", role: "guest" },
      }
    );
    expect(projectEmailAdd.status).toBe(400);

    // Adding by username works and redacts email for non-admins.
    const groupUserAdd = await call("/api/v1/groups/p2-grp/members", {
      method: "POST",
      cookie: nonAdminOwner.cookie,
      body: { identifier: "p2victim", role: "guest" },
    });
    expect(groupUserAdd.status).toBe(201);
    expect(
      (groupUserAdd.json!.member as { user: { email: string | null } }).user
        .email
    ).toBeNull();

    const groupMembers = await call("/api/v1/groups/p2-grp/members", {
      cookie: nonAdminOwner.cookie,
    });
    expect(
      (
        groupMembers.json!.members as Array<{
          user: { email: string | null };
        }>
      ).every((m) => m.user.email === null)
    ).toBe(true);

    const projectUserAdd = await call(
      "/api/v1/groups/p2-grp/projects/p2-proj/members",
      {
        method: "POST",
        cookie: nonAdminOwner.cookie,
        body: { identifier: "p2victim", role: "guest" },
      }
    );
    expect(projectUserAdd.status).toBe(201);
    expect(
      (projectUserAdd.json!.member as { user: { email: string | null } }).user
        .email
    ).toBeNull();

    const projectMembersNonAdmin = await call(
      "/api/v1/groups/p2-grp/projects/p2-proj/members",
      { cookie: nonAdminOwner.cookie }
    );
    expect(
      (
        projectMembersNonAdmin.json!.members as Array<{
          user: { email: string | null };
        }>
      ).every((m) => m.user.email === null)
    ).toBe(true);

    // Site admins retain email visibility and email lookup.
    const adminEmailAdd = await call(
      "/api/v1/groups/p2-grp/projects/p2-proj/members",
      {
        method: "POST",
        cookie: admin.cookie,
        customEnv: adminEnv,
        body: { identifier: "p2target@example.com", role: "guest" },
      }
    );
    expect(adminEmailAdd.status).toBe(201);
    expect(
      (
        adminEmailAdd.json!.member as {
          user: { id: string; email: string | null };
        }
      ).user.id
    ).toBe(emailTarget.id);
    const projectMembersAdmin = await call(
      "/api/v1/groups/p2-grp/projects/p2-proj/members",
      { cookie: admin.cookie, customEnv: adminEnv }
    );
    expect(projectMembersAdmin.status).toBe(200);
    expect(
      (
        projectMembersAdmin.json!.members as Array<{
          user: { email: string | null };
        }>
      ).some((m) => m.user.email === "p2victim@example.com")
    ).toBe(true);

    // Role updates write audit_events records.
    const groupRolePatch = await call(
      `/api/v1/groups/p2-grp/members/${victim.id}`,
      {
        method: "PATCH",
        cookie: nonAdminOwner.cookie,
        body: { role: "reporter" },
      }
    );
    expect(groupRolePatch.status).toBe(200);
    const projectRolePatch = await call(
      `/api/v1/groups/p2-grp/projects/p2-proj/members/${victim.id}`,
      {
        method: "PATCH",
        cookie: nonAdminOwner.cookie,
        body: { role: "developer" },
      }
    );
    expect(projectRolePatch.status).toBe(200);

    const { db } = await getTestDatabase();
    const audits = await db.select().from(auditEvents);
    expect(audits.some((a) => a.action === "group.member_updated")).toBe(true);
    expect(audits.some((a) => a.action === "project.member_updated")).toBe(
      true
    );
  });

  it("P2-H3: protects merged merge requests from deletion, author tampering, and structural mutation", async () => {
    const owner = await signup("MR Owner", "p2mrown");
    const dev = await signup("MR Dev", "p2mrdev");

    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "p2-mr-grp", name: "P2 MR", visibility: "private" },
    });
    await call("/api/v1/groups/p2-mr-grp/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "repo", name: "Repo", visibility: "private" },
    });
    const P = "/api/v1/groups/p2-mr-grp/projects/repo";
    await call(`${P}/members`, {
      method: "POST",
      cookie: owner.cookie,
      body: { identifier: "p2mrdev", role: "developer" },
    });
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: { branch: "feat/p2h3", baseBranch: "main" },
    });

    const created = await call(`${P}/merge_requests`, {
      method: "POST",
      cookie: dev.cookie,
      body: {
        title: "Audit trail MR",
        description: "Original description",
        sourceBranch: "feat/p2h3",
        targetBranch: "main",
      },
    });
    expect(created.status).toBe(201);
    const iid = (created.json!.mergeRequest as { iid: number }).iid;
    const mrId = (created.json!.mergeRequest as { id: string }).id;

    const merged = await call(`${P}/merge_requests/${iid}/merge`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });
    expect(merged.status).toBe(200);

    const { db } = await getTestDatabase();
    const notesBefore = await db
      .select()
      .from(notes)
      .where(eq(notes.noteableId, mrId));
    expect(notesBefore.length).toBeGreaterThanOrEqual(1);

    // Merged MR cannot be deleted even by maintainer/owner.
    expect(
      (
        await call(`${P}/merge_requests/${iid}`, {
          method: "DELETE",
          cookie: owner.cookie,
        })
      ).status
    ).toBe(409);
    expect(
      (
        await call(`${P}/merge_requests/${iid}`, {
          method: "DELETE",
          cookie: dev.cookie,
        })
      ).status
    ).toBe(409);

    // Developer author cannot edit a merged MR; maintainer can edit title/description only.
    const devView = await call(`${P}/merge_requests/${iid}`, {
      cookie: dev.cookie,
    });
    expect(
      (devView.json!.mergeRequest as { canEdit: boolean; canDelete: boolean })
        .canEdit
    ).toBe(false);
    expect(
      (devView.json!.mergeRequest as { canEdit: boolean; canDelete: boolean })
        .canDelete
    ).toBe(false);

    expect(
      (
        await call(`${P}/merge_requests/${iid}`, {
          method: "PATCH",
          cookie: dev.cookie,
          body: { title: "Rewritten history" },
        })
      ).status
    ).toBe(403);

    const ownerView = await call(`${P}/merge_requests/${iid}`, {
      cookie: owner.cookie,
    });
    expect(
      (ownerView.json!.mergeRequest as { canEdit: boolean; canDelete: boolean })
        .canEdit
    ).toBe(true);
    expect(
      (ownerView.json!.mergeRequest as { canEdit: boolean; canDelete: boolean })
        .canDelete
    ).toBe(false);

    for (const badPatch of [
      { targetBranch: "other" },
      { reviewerIds: [owner.id] },
      { draft: true },
    ]) {
      const res = await call(`${P}/merge_requests/${iid}`, {
        method: "PATCH",
        cookie: owner.cookie,
        body: badPatch,
      });
      expect(res.status).toBe(409);
    }

    const okPatch = await call(`${P}/merge_requests/${iid}`, {
      method: "PATCH",
      cookie: owner.cookie,
      body: { title: "Audit trail MR (annotated)" },
    });
    expect(okPatch.status).toBe(200);

    // Merged MR and its system notes remain intact.
    const [mrRow] = await db
      .select()
      .from(mergeRequests)
      .where(eq(mergeRequests.id, mrId));
    expect(mrRow?.state).toBe("merged");
    const notesAfter = await db
      .select()
      .from(notes)
      .where(eq(notes.noteableId, mrId));
    expect(notesAfter.length).toBeGreaterThanOrEqual(notesBefore.length);
  });

  it("P2-M1 & P2-M3: returns uniform 403 on closed signup and throttles distributed web sign-in spraying", async () => {
    await signup("First User", "p2first");

    const prodOrigin = "https://git.example.com";
    const prodEnv = {
      ...env,
      ENVIRONMENT: undefined,
      ALLOW_PUBLIC_SIGNUP: "false",
      APP_URL: prodOrigin,
      BETTER_AUTH_URL: prodOrigin,
    } as unknown as Env;

    // P2-M1: Existing username/email and nonexistent accounts receive identical 403 SIGNUP_CLOSED.
    const existingProbe = await app.request(
      `${prodOrigin}/api/auth/sign-up/email`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: prodOrigin,
        },
        body: JSON.stringify({
          name: "Duplicate",
          email: "p2first@example.com",
          username: "p2first",
          password: "correct-horse-battery-staple",
        }),
      },
      prodEnv
    );
    const nonexistentProbe = await app.request(
      `${prodOrigin}/api/auth/sign-up/email`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: prodOrigin,
        },
        body: JSON.stringify({
          name: "Nobody",
          email: "nobody-999@example.com",
          username: "nobody999",
          password: "correct-horse-battery-staple",
        }),
      },
      prodEnv
    );
    expect(existingProbe.status).toBe(403);
    expect(nonexistentProbe.status).toBe(403);
    expect(await existingProbe.json()).toEqual(await nonexistentProbe.json());

    // P2-M3: Distributed password spray mixing email + username sign-in shares one per-account bucket.
    for (let i = 0; i < 20; i += 1) {
      const useEmail = i % 2 === 0;
      const res = await app.request(
        `${prodOrigin}${useEmail ? "/api/auth/sign-in/email" : "/api/auth/sign-in/username"}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: prodOrigin,
            "cf-connecting-ip": `198.51.100.${i + 10}`,
          },
          body: JSON.stringify(
            useEmail
              ? { email: "p2first@example.com", password: "wrong-password" }
              : { username: "p2first", password: "wrong-password" }
          ),
        },
        prodEnv
      );
      expect(res.status).toBe(401);
    }

    const throttled = await app.request(
      `${prodOrigin}/api/auth/sign-in/email`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: prodOrigin,
          "cf-connecting-ip": "198.51.100.250",
        },
        body: JSON.stringify({
          email: "p2first@example.com",
          password: "wrong-password",
        }),
      },
      prodEnv
    );
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThanOrEqual(
      1
    );
  });

  it("P2-M2: rejects leading-dash branch/tag creation and refuses leading-dash defaultBranch on sync", async () => {
    const owner = await signup("Ref Owner", "p2refown");
    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "p2-ref", name: "P2 Ref", visibility: "private" },
    });
    const projRes = await call("/api/v1/groups/p2-ref/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "repo", name: "Repo", visibility: "private" },
    });
    const projectId = (projRes.json!.project as { id: string }).id;
    const P = "/api/v1/groups/p2-ref/projects/repo";
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });

    const badBranch = await call(`${P}/repository/branches`, {
      method: "POST",
      cookie: owner.cookie,
      body: { name: "--upload-pack=sh", sourceRef: "main" },
    });
    expect(badBranch.status).toBe(400);

    const badTag = await call(`${P}/releases`, {
      method: "POST",
      cookie: owner.cookie,
      body: { tagName: "-v1", title: "Bad tag", description: "" },
    });
    expect(badTag.status).toBe(400);

    // Even on a fresh repo with no branches in git_refs, a leading-dash ref push
    // must not overwrite projects.defaultBranch.
    const { db } = await getTestDatabase();
    await db.delete(gitRefs).where(eq(gitRefs.projectId, projectId));
    const [projRow] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId));
    const syncRes = await syncPushEvent(
      db,
      getFakeGitStorage("cloudflare-git"),
      env,
      {
        type: "cf.artifacts.repo.pushed",
        source: {
          namespace: projRow!.artifactsNamespace,
          repoName: projRow!.artifactsRepoName,
        },
        payload: {
          ref: "refs/heads/--evil",
          before: "0".repeat(40),
          after: "a".repeat(40),
          commits: [],
          commitsTruncated: false,
        },
      }
    );
    expect(syncRes.status).toBe("synced");
    const [afterSync] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId));
    expect(afterSync!.defaultBranch).toBe("main");
  });

  it("P2-M4: hides code/member activity events and project owners from non-members and guests", async () => {
    const owner = await signup("Feed Owner", "p2feedown");
    const guest = await signup("Feed Guest", "p2feedgst");
    const nonMember = await signup("Feed NonMember", "p2feednon");

    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "p2-feed", name: "P2 Feed", visibility: "internal" },
    });
    await call("/api/v1/groups/p2-feed/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "repo", name: "Repo", visibility: "internal" },
    });
    const P = "/api/v1/groups/p2-feed/projects/repo";
    await call(`${P}/members`, {
      method: "POST",
      cookie: owner.cookie,
      body: { identifier: "p2feedgst", role: "guest" },
    });
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });
    await call(`${P}/repository/branches`, {
      method: "POST",
      cookie: owner.cookie,
      body: { name: "secret-branch", sourceRef: "main" },
    });
    await call(`${P}/issues`, {
      method: "POST",
      cookie: owner.cookie,
      body: { title: "Public issue", description: "" },
    });

    // Non-member viewing an internal project gets null owner / empty owners.
    const projNonMember = await call(P, { cookie: nonMember.cookie });
    expect(projNonMember.status).toBe(200);
    expect(
      (projNonMember.json!.project as { owner: unknown; owners: unknown[] })
        .owner
    ).toBeNull();
    expect(
      (projNonMember.json!.project as { owner: unknown; owners: unknown[] })
        .owners
    ).toEqual([]);

    // Non-member sees neither code events (branch.created) nor membership events (project.member_added).
    const nonMemberProjAct = await call(`${P}/activity`, {
      cookie: nonMember.cookie,
    });
    expect(nonMemberProjAct.status).toBe(200);
    const nonMemberActions = (
      nonMemberProjAct.json!.activity as Array<{ action: string }>
    ).map((e) => e.action);
    expect(nonMemberActions).toContain("issue.opened");
    expect(nonMemberActions).not.toContain("branch.created");
    expect(nonMemberActions).not.toContain("project.member_added");

    const nonMemberDash = await call("/api/v1/dashboard", {
      cookie: nonMember.cookie,
    });
    expect(nonMemberDash.status).toBe(200);
    const nonMemberGlobalActions = (
      nonMemberDash.json!.activity as Array<{ action: string }>
    ).map((e) => e.action);
    expect(nonMemberGlobalActions).not.toContain("branch.created");
    expect(nonMemberGlobalActions).not.toContain("project.member_added");

    // Guest member does not see code-only events (branch.created), though issue.opened is visible.
    const guestProjAct = await call(`${P}/activity`, { cookie: guest.cookie });
    expect(guestProjAct.status).toBe(200);
    const guestActions = (
      guestProjAct.json!.activity as Array<{ action: string }>
    ).map((e) => e.action);
    expect(guestActions).toContain("issue.opened");
    expect(guestActions).not.toContain("branch.created");

    const guestDash = await call("/api/v1/dashboard", {
      cookie: guest.cookie,
    });
    expect(guestDash.status).toBe(200);
    const guestGlobalActions = (
      guestDash.json!.activity as Array<{ action: string }>
    ).map((e) => e.action);
    expect(guestGlobalActions).not.toContain("branch.created");
  });

  it("P2-M5 & P2-L5: validates displayUsername/name on profile update, disables /api/auth/error, and sets headers on 413 & SPA", async () => {
    const user1 = await signup("Profile User", "p2profile");

    // Spoofed displayUsername that does not match username is rejected.
    const spoofed = await call("/api/auth/update-user", {
      method: "POST",
      cookie: user1.cookie,
      body: { displayUsername: "admin" },
    });
    expect(spoofed.status).toBe(400);

    // Oversized or control-char name is rejected.
    const hugeName = await call("/api/auth/update-user", {
      method: "POST",
      cookie: user1.cookie,
      body: { name: "A".repeat(101) },
    });
    expect(hugeName.status).toBe(400);

    const ctrlName = await call("/api/auth/update-user", {
      method: "POST",
      cookie: user1.cookie,
      body: { name: "Bad\u0007Name" },
    });
    expect(ctrlName.status).toBe(400);

    // Case-only displayUsername matching username succeeds.
    const validCase = await call("/api/auth/update-user", {
      method: "POST",
      cookie: user1.cookie,
      body: { displayUsername: "P2Profile" },
    });
    expect(validCase.status).toBe(200);

    // Better Auth's built-in /api/auth/error HTML page is disabled.
    const authErr = await call("/api/auth/error");
    expect(authErr.status).toBe(404);

    // 413 from API bodyLimit still includes security headers & request ID.
    const hugeBody = JSON.stringify({
      slug: "huge",
      name: "Huge",
      description: "x".repeat(2 * 1024 * 1024 + 512),
    });
    const tooLarge = await app.request(
      `${origin}/api/v1/groups`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: user1.cookie,
          origin,
        },
        body: hugeBody,
      },
      env
    );
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.headers.get("x-content-type-options")).toBe("nosniff");
    expect(tooLarge.headers.get("x-frame-options")).toBe("DENY");
    expect(tooLarge.headers.get("cross-origin-opener-policy")).toBe(
      "same-origin"
    );
    expect(tooLarge.headers.get("x-request-id")).toBeTruthy();

    // SPA _headers restricts img-src (no https:) and sets COOP.
    const headersFile = readFileSync("public/_headers", "utf8");
    expect(headersFile).toContain("Cross-Origin-Opener-Policy: same-origin");
    expect(headersFile).toContain("img-src 'self' data:;");
    expect(headersFile).not.toContain("img-src 'self' data: https:");
  });

  it("P2-M6: enforces confidential issue declassification RBAC, min assignment roles, and todo visibility on mutations", async () => {
    const owner = await signup("RBAC Owner", "p2rbacown");
    const dev = await signup("RBAC Dev", "p2rbacdev");
    const reporter = await signup("RBAC Reporter", "p2rbacrep");
    const guest = await signup("RBAC Guest", "p2rbacgst");

    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "p2-rbac", name: "P2 RBAC", visibility: "private" },
    });
    await call("/api/v1/groups/p2-rbac/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "repo", name: "Repo", visibility: "private" },
    });
    const P = "/api/v1/groups/p2-rbac/projects/repo";
    for (const [identifier, role] of [
      ["p2rbacdev", "developer"],
      ["p2rbacrep", "reporter"],
      ["p2rbacgst", "guest"],
    ] as const) {
      await call(`${P}/members`, {
        method: "POST",
        cookie: owner.cookie,
        body: { identifier, role },
      });
    }
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: { branch: "feat/m6", baseBranch: "main" },
    });

    // Reporter creates a confidential issue, then cannot declassify it; developer can.
    const confCreate = await call(`${P}/issues`, {
      method: "POST",
      cookie: reporter.cookie,
      body: {
        title: "Security bug",
        description: "Confidential details",
        confidential: true,
        assigneeIds: [reporter.id],
      },
    });
    expect(confCreate.status).toBe(201);
    const confIid = (confCreate.json!.issue as { iid: number }).iid;

    expect(
      (
        await call(`${P}/issues/${confIid}`, {
          method: "PATCH",
          cookie: reporter.cookie,
          body: { confidential: false },
        })
      ).status
    ).toBe(403);

    // Guest cannot be assigned to a confidential issue via PATCH.
    expect(
      (
        await call(`${P}/issues/${confIid}`, {
          method: "PATCH",
          cookie: dev.cookie,
          body: { assigneeIds: [guest.id] },
        })
      ).status
    ).toBe(400);

    // Developer can declassify the confidential issue.
    expect(
      (
        await call(`${P}/issues/${confIid}`, {
          method: "PATCH",
          cookie: dev.cookie,
          body: { confidential: false },
        })
      ).status
    ).toBe(200);

    // MR assignees require reporter+ and MR reviewers require developer+.
    expect(
      (
        await call(`${P}/merge_requests`, {
          method: "POST",
          cookie: dev.cookie,
          body: {
            title: "Bad assignee",
            sourceBranch: "feat/m6",
            targetBranch: "main",
            assigneeIds: [guest.id],
          },
        })
      ).status
    ).toBe(400);
    expect(
      (
        await call(`${P}/merge_requests`, {
          method: "POST",
          cookie: dev.cookie,
          body: {
            title: "Bad reviewer",
            sourceBranch: "feat/m6",
            targetBranch: "main",
            reviewerIds: [reporter.id],
          },
        })
      ).status
    ).toBe(400);
    expect(
      (
        await call(`${P}/merge_requests`, {
          method: "POST",
          cookie: dev.cookie,
          body: {
            title: "Valid MR",
            sourceBranch: "feat/m6",
            targetBranch: "main",
            assigneeIds: [reporter.id],
            reviewerIds: [owner.id],
          },
        })
      ).status
    ).toBe(201);

    // Demote reporter to guest; their pending MR todo is now hidden and cannot be mutated.
    const { db } = await getTestDatabase();
    const [hiddenTodo] = await db
      .select()
      .from(todos)
      .where(eq(todos.userId, reporter.id));
    expect(hiddenTodo).toBeDefined();

    await call(`${P}/members/${reporter.id}`, {
      method: "PATCH",
      cookie: owner.cookie,
      body: { role: "guest" },
    });

    const singleDone = await call(`/api/v1/todos/${hiddenTodo!.id}/done`, {
      method: "POST",
      cookie: reporter.cookie,
      body: {},
    });
    expect(singleDone.status).toBe(404);

    const doneAll = await call("/api/v1/todos/done-all", {
      method: "POST",
      cookie: reporter.cookie,
      body: {},
    });
    expect(doneAll.status).toBe(200);
    expect(doneAll.json!.updated).toBe(0);

    const [afterTodo] = await db
      .select()
      .from(todos)
      .where(eq(todos.id, hiddenTodo!.id));
    expect(afterTodo!.state).toBe("pending");
  });

  it("P2-L1, P2-L3, P2-L4 & P2-L5: hardens git-proxy redirects/headers, chunks 50+ labels/25+ reviewers, sanitizes Unicode raw filenames, and upgrades v1 tokens", async () => {
    const owner = await signup("Low Owner 2", "p2lowown");
    await call("/api/v1/groups", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "p2-low", name: "P2 Low", visibility: "private" },
    });
    const projRes = await call("/api/v1/groups/p2-low/projects", {
      method: "POST",
      cookie: owner.cookie,
      body: { slug: "repo", name: "Repo", visibility: "private" },
    });
    const projectId = (projRes.json!.project as { id: string }).id;
    const P = "/api/v1/groups/p2-low/projects/repo";
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });
    await call(`${P}/repository/dev-seed`, {
      method: "POST",
      cookie: owner.cookie,
      body: { branch: "feat/low", baseBranch: "main" },
    });

    const { db } = await getTestDatabase();
    const [projRow] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId));

    // P2-L1: git-proxy refuses 3xx upstream redirects, strips unexpected headers, and strips ?expires= on Bearer passthrough.
    await db
      .update(projects)
      .set({
        artifactsRemote: `https://artifacts.cloudflare.net/git/cloudflare-git/${projRow!.artifactsRepoName}.git`,
      })
      .where(eq(projects.id, projectId));

    let capturedUpstreamAuth = "";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://attacker.example/leak" },
        })
      )
      .mockImplementationOnce(async (_url: unknown, init?: RequestInit) => {
        capturedUpstreamAuth =
          new Headers(init?.headers).get("authorization") ?? "";
        return new Response("0000", {
          status: 200,
          headers: {
            "content-type": "application/x-git-upload-pack-advertisement",
            "x-unexpected-upstream": "must-be-stripped",
            "access-control-allow-origin": "*",
            "set-cookie": "evil=1",
          },
        });
      });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const redirectRes = await app.request(
        `${origin}/p2-low/repo.git/info/refs?service=git-upload-pack`,
        {
          headers: {
            authorization: `Basic ${btoa("p2lowown:correct-horse-battery-staple")}`,
          },
        },
        env
      );
      expect(redirectRes.status).toBe(502);

      const okRes = await app.request(
        `${origin}/p2-low/repo.git/info/refs?service=git-upload-pack`,
        {
          headers: {
            authorization:
              "Bearer art_v1_abcdefghijklmnopqrstuvwxyz1234?expires=9999999999",
          },
        },
        env
      );
      expect(okRes.status).toBe(200);
      expect(capturedUpstreamAuth).toBe(
        "Bearer art_v1_abcdefghijklmnopqrstuvwxyz1234"
      );
      expect(okRes.headers.get("content-type")).toBe(
        "application/x-git-upload-pack-advertisement"
      );
      expect(okRes.headers.get("x-unexpected-upstream")).toBeNull();
      expect(okRes.headers.get("access-control-allow-origin")).toBeNull();
      expect(okRes.headers.get("set-cookie")).toBeNull();
      expect(okRes.headers.get("cache-control")).toBe("no-store");
    } finally {
      vi.unstubAllGlobals();
    }

    // P2-L3: 50 non-board labels (+ default board label = 51) on issue and 25 reviewers on MR stay under D1 100-param cap.
    const createdLabelIds: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      const l = await call(`${P}/labels`, {
        method: "POST",
        cookie: owner.cookie,
        body: { title: `lbl-${i}`, color: "#3b82f6" },
      });
      expect(l.status).toBe(201);
      createdLabelIds.push((l.json!.label as { id: string }).id);
    }
    const bigIssue = await call(`${P}/issues`, {
      method: "POST",
      cookie: owner.cookie,
      body: {
        title: "51-label issue",
        description: "",
        labelIds: createdLabelIds,
      },
    });
    expect(bigIssue.status).toBe(201);
    expect((bigIssue.json!.issue as { labels: unknown[] }).labels).toHaveLength(
      51
    );

    const reviewerIds: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const rev = await signup(`Rev ${i}`, `p2rev${i}`);
      await call(`${P}/members`, {
        method: "POST",
        cookie: owner.cookie,
        body: { identifier: `p2rev${i}`, role: "developer" },
      });
      reviewerIds.push(rev.id);
    }
    const bigMr = await call(`${P}/merge_requests`, {
      method: "POST",
      cookie: owner.cookie,
      body: {
        title: "25-reviewer MR",
        sourceBranch: "feat/low",
        targetBranch: "main",
        reviewerIds,
      },
    });
    expect(bigMr.status).toBe(201);
    expect(
      (bigMr.json!.mergeRequest as { reviewers: unknown[] }).reviewers
    ).toHaveLength(25);

    // P2-L4: Unicode + punctuation raw download returns ASCII fallback filename and RFC 5987 filename*.
    const fake = getFakeGitStorage("cloudflare-git");
    const repo = fake.repos.get(projRow!.artifactsRepoName)!;
    const unicodeName = "日本語 (test)'s*.txt";
    const origReadFile = repo.readFile.bind(repo);
    repo.readFile = async (args) =>
      args.path === unicodeName
        ? new Blob(["hello unicode"])
        : origReadFile(args);
    const rawRes = await call(
      `${P}/repository/raw?ref=main&path=${encodeURIComponent(unicodeName)}`,
      { cookie: owner.cookie }
    );
    expect(rawRes.status).toBe(200);
    const disposition = rawRes.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]+"; /);
    expect(disposition).toContain("filename*=UTF-8''");
    expect(disposition).toContain("%28test%29%27s%2A.txt");

    // P2-L5: Legacy v1 provider connection token decrypts and upgrades transparently to v2.
    const enc = new TextEncoder();
    const v1Digest = await crypto.subtle.digest(
      "SHA-256",
      enc.encode(`cloudflare-git:provider-token:v1:${env.PROVIDER_TOKEN_KEY!}`)
    );
    const v1Key = await crypto.subtle.importKey(
      "raw",
      v1Digest,
      "AES-GCM",
      false,
      ["encrypt"]
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      v1Key,
      enc.encode("ghp_legacy_v1_secret")
    );
    const v1Envelope = `v1.${Buffer.from(iv).toString("base64")}.${Buffer.from(ct).toString("base64")}`;
    await db.insert(providerConnections).values({
      userId: owner.id,
      provider: "github",
      encryptedToken: v1Envelope,
      externalUserId: "12345",
      externalUsername: "legacy-octocat",
      externalName: "Legacy",
    });

    const plaintext = await optionalProviderConnectionToken(
      db,
      env.PROVIDER_TOKEN_KEY!,
      owner.id,
      "github"
    );
    expect(plaintext).toBe("ghp_legacy_v1_secret");

    const [upgradedRow] = await db
      .select()
      .from(providerConnections)
      .where(eq(providerConnections.userId, owner.id));
    expect(upgradedRow!.encryptedToken.startsWith("v2.")).toBe(true);
  });
});
