import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "@worker/app";
import { getFakeGitStorage } from "@worker/artifacts/fake-storage";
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
  } as unknown as Env;
});

afterAll(async () => {
  await closeTestDatabase();
});

async function call(
  path: string,
  options: { method?: string; cookie?: string; body?: unknown } = {}
) {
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
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  return {
    status: response.status,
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
    throw new Error(`Signup failed: ${result.status}`);
  }
  return result.cookie;
}

describe("branches, owners, commit diffs, compare, and server-side merge", () => {
  it("lists branches with owners and MRs, creates/deletes branches, diffs commits, compares refs, and merges/deletes MRs", async () => {
    const ownerCookie = await signup("Ozomg Owner", "ozowner");
    const devCookie = await signup("Dev User", "ozdev");
    const reporterCookie = await signup("Reporter User", "ozreporter");

    expect(
      (
        await call("/api/v1/groups", {
          method: "POST",
          cookie: ownerCookie,
          body: {
            slug: "oz-group",
            name: "OZ Group",
            visibility: "private",
          },
        })
      ).status
    ).toBe(201);

    expect(
      (
        await call("/api/v1/groups/oz-group/projects", {
          method: "POST",
          cookie: ownerCookie,
          body: {
            slug: "ozomg",
            name: "ozomg",
            visibility: "private",
          },
        })
      ).status
    ).toBe(201);

    const base = "/api/v1/groups/oz-group/projects/ozomg";

    // Add developer and reporter members
    expect(
      (
        await call(`${base}/members`, {
          method: "POST",
          cookie: ownerCookie,
          body: { identifier: "ozdev", role: "developer" },
        })
      ).status
    ).toBe(201);
    expect(
      (
        await call(`${base}/members`, {
          method: "POST",
          cookie: ownerCookie,
          body: { identifier: "ozreporter", role: "reporter" },
        })
      ).status
    ).toBe(201);

    // Project endpoint exposes owner metadata without emails
    const projectRes = await call(base, { cookie: reporterCookie });
    expect(projectRes.status).toBe(200);
    const proj = projectRes.json!.project as {
      owner: { name: string; username: string; email: string | null } | null;
      owners: Array<{ name: string; email: string | null }>;
    };
    expect(proj.owner?.name).toBe("Ozomg Owner");
    expect(proj.owner?.email).toBeNull();
    expect(proj.owners.length).toBeGreaterThanOrEqual(1);

    // Seed main and a feature branch
    const mainSeed = await call(`${base}/repository/dev-seed`, {
      method: "POST",
      cookie: ownerCookie,
      body: {},
    });
    expect(mainSeed.status).toBe(200);
    const mainSha = (mainSeed.json as { commit: string }).commit;

    const featureSeed = await call(`${base}/repository/dev-seed`, {
      method: "POST",
      cookie: ownerCookie,
      body: { branch: "feature/oz-branch", baseBranch: "main" },
    });
    expect(featureSeed.status).toBe(200);
    const featureSha = (featureSeed.json as { commit: string }).commit;

    // Root commit diff lists all initial files as added
    const rootDiff = await call(`${base}/repository/commits/${mainSha}/diff`, {
      cookie: reporterCookie,
    });
    expect(rootDiff.status).toBe(200);
    const rootFiles = rootDiff.json!.files as Array<{
      path: string;
      status: string;
    }>;
    expect(
      rootFiles.some((f) => f.path === "README.md" && f.status === "added")
    ).toBe(true);

    // Feature commit diff & file patch
    const commitDiff = await call(
      `${base}/repository/commits/${featureSha}/diff`,
      { cookie: reporterCookie }
    );
    expect(commitDiff.status).toBe(200);
    const commitFiles = commitDiff.json!.files as Array<{
      path: string;
      status: string;
    }>;
    expect(commitFiles.some((f) => f.path === "CHANGELOG.md")).toBe(true);

    const commitPatch = await call(
      `${base}/repository/commits/${featureSha}/diff/file?path=CHANGELOG.md`,
      { cookie: reporterCookie }
    );
    expect(commitPatch.status).toBe(200);
    expect(
      (commitPatch.json!.patch as { additions: number }).additions
    ).toBeGreaterThan(0);

    // Compare main..feature/oz-branch
    const compareRes = await call(
      `${base}/repository/compare?base=main&head=${encodeURIComponent("feature/oz-branch")}`,
      { cookie: reporterCookie }
    );
    expect(compareRes.status).toBe(200);
    expect(
      (compareRes.json!.commits as Array<{ hash: string }>).map((c) => c.hash)
    ).toContain(featureSha);
    expect(
      (compareRes.json!.files as Array<{ path: string }>).some(
        (f) => f.path === "CHANGELOG.md"
      )
    ).toBe(true);

    const comparePatch = await call(
      `${base}/repository/compare/file?base=main&head=${encodeURIComponent("feature/oz-branch")}&path=src/index.ts`,
      { cookie: reporterCookie }
    );
    expect(comparePatch.status).toBe(200);
    expect(
      (comparePatch.json!.patch as { hunks: unknown[] }).hunks.length
    ).toBeGreaterThan(0);

    // Create branch: reporter rejected, developer succeeds, duplicate rejected
    expect(
      (
        await call(`${base}/repository/branches`, {
          method: "POST",
          cookie: reporterCookie,
          body: { name: "feature/nope", fromRef: "main" },
        })
      ).status
    ).toBe(403);

    const createdBranch = await call(`${base}/repository/branches`, {
      method: "POST",
      cookie: devCookie,
      body: { name: "feature/temp-branch", fromRef: "main" },
    });
    expect(createdBranch.status).toBe(201);
    expect((createdBranch.json!.branch as { name: string }).name).toBe(
      "feature/temp-branch"
    );

    expect(
      (
        await call(`${base}/repository/branches`, {
          method: "POST",
          cookie: devCookie,
          body: { name: "feature/temp-branch", fromRef: "main" },
        })
      ).status
    ).toBe(409);

    // Cannot delete default branch; reporter cannot delete any branch; developer can delete non-default branch
    expect(
      (
        await call(`${base}/repository/branches?name=main`, {
          method: "DELETE",
          cookie: ownerCookie,
        })
      ).status
    ).toBe(409);

    expect(
      (
        await call(`${base}/repository/branches?name=feature%2Ftemp-branch`, {
          method: "DELETE",
          cookie: reporterCookie,
        })
      ).status
    ).toBe(403);

    expect(
      (
        await call(`${base}/repository/branches?name=feature%2Ftemp-branch`, {
          method: "DELETE",
          cookie: devCookie,
        })
      ).status
    ).toBe(204);

    // Open a draft MR for feature/oz-branch -> main
    const mrCreate = await call(`${base}/merge_requests`, {
      method: "POST",
      cookie: devCookie,
      body: {
        title: "Merge feature oz-branch",
        description: "Test merge & changeset retention",
        sourceBranch: "feature/oz-branch",
        targetBranch: "main",
        draft: true,
      },
    });
    expect(mrCreate.status).toBe(201);
    const iid = (mrCreate.json!.mergeRequest as { iid: number }).iid;

    // Branches list shows linked MR and commit metadata
    const branchesRes = await call(`${base}/repository/branches`, {
      cookie: reporterCookie,
    });
    expect(branchesRes.status).toBe(200);
    const branchList = branchesRes.json!.branches as Array<{
      name: string;
      isDefault: boolean;
      commit: { author: { name: string } } | null;
      mergeRequest: { iid: number; state: string; draft: boolean } | null;
    }>;
    expect(branchList.map((b) => b.name)).toEqual([
      "main",
      "feature/oz-branch",
    ]);
    expect(branchList[0]!.isDefault).toBe(true);
    expect(branchList[1]!.commit?.author.name).toBeTruthy();
    expect(branchList[1]!.mergeRequest).toMatchObject({
      iid,
      state: "opened",
      draft: true,
    });

    // Cannot merge while draft
    expect(
      (
        await call(`${base}/merge_requests/${iid}/merge`, {
          method: "POST",
          cookie: ownerCookie,
          body: { strategy: "merge_commit" },
        })
      ).status
    ).toBe(409);

    // Mark ready
    expect(
      (
        await call(`${base}/merge_requests/${iid}`, {
          method: "PATCH",
          cookie: devCookie,
          body: { draft: false },
        })
      ).status
    ).toBe(200);

    // Developer cannot server-merge (requires maintainer+)
    expect(
      (
        await call(`${base}/merge_requests/${iid}/merge`, {
          method: "POST",
          cookie: devCookie,
          body: { strategy: "merge_commit" },
        })
      ).status
    ).toBe(403);

    // Owner merges MR with merge_commit and deletes source branch
    const mergedRes = await call(`${base}/merge_requests/${iid}/merge`, {
      method: "POST",
      cookie: ownerCookie,
      body: { strategy: "merge_commit", deleteSourceBranch: true },
    });
    expect(mergedRes.status).toBe(200);
    expect(mergedRes.json!.sourceBranchDeleted).toBe(true);
    const mergedMr = mergedRes.json!.mergeRequest as {
      state: string;
      mergeDetection: string;
      mergeCommitSha: string;
      sourceBranchExists: boolean;
    };
    expect(mergedMr.state).toBe("merged");
    expect(mergedMr.mergeDetection).toBe("merge_commit");
    expect(mergedMr.mergeCommitSha).toBeTruthy();
    expect(mergedMr.sourceBranchExists).toBe(false);

    // Merged MR STILL shows its full changeset and commits even after source branch deletion!
    const mergedDiff = await call(`${base}/merge_requests/${iid}/diff`, {
      cookie: reporterCookie,
    });
    expect(mergedDiff.status).toBe(200);
    expect(
      (mergedDiff.json!.files as Array<{ path: string }>).some(
        (f) => f.path === "CHANGELOG.md"
      )
    ).toBe(true);

    const mergedCommits = await call(`${base}/merge_requests/${iid}/commits`, {
      cookie: reporterCookie,
    });
    expect(mergedCommits.status).toBe(200);
    expect(
      (mergedCommits.json!.commits as Array<{ hash: string }>).map(
        (c) => c.hash
      )
    ).toContain(featureSha);

    // Conflict scenario: diverge a branch with conflicting edit to README.md
    const fake = getFakeGitStorage("cloudflare-git");
    const repoName = [...fake.repos.keys()].at(-1)!;
    const currentMainSha = (await fake.listRefs(repoName)).find(
      (r) => r.ref === "refs/heads/main"
    )!.oid;

    await call(`${base}/repository/branches`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "feature/conflict", fromRef: "main" },
    });
    const conflictCommit = fake.seedCommit(repoName, {
      branch: "feature/conflict",
      parentSha: currentMainSha,
      message: "Conflict edit on feature",
      files: { "README.md": "feature conflicting line\n" },
    });
    const mainCommit = fake.seedCommit(repoName, {
      branch: "main",
      parentSha: currentMainSha,
      message: "Conflict edit on main",
      files: { "README.md": "main conflicting line\n" },
    });
    expect(conflictCommit.hash).not.toBe(mainCommit.hash);
    await call(`${base}/repository/refresh`, {
      method: "POST",
      cookie: ownerCookie,
    });

    const conflictMr = await call(`${base}/merge_requests`, {
      method: "POST",
      cookie: ownerCookie,
      body: {
        title: "Conflicting MR",
        description: "",
        sourceBranch: "feature/conflict",
        targetBranch: "main",
      },
    });
    expect(conflictMr.status).toBe(201);
    const conflictIid = (conflictMr.json!.mergeRequest as { iid: number }).iid;

    const conflictMerge = await call(
      `${base}/merge_requests/${conflictIid}/merge`,
      {
        method: "POST",
        cookie: ownerCookie,
        body: { strategy: "merge_commit" },
      }
    );
    expect(conflictMerge.status).toBe(409);
    expect(
      (
        conflictMerge.json!.error as {
          details?: { conflicts?: string[] };
        }
      ).details?.conflicts
    ).toEqual(["README.md"]);

    // Delete MR
    expect(
      (
        await call(`${base}/merge_requests/${conflictIid}`, {
          method: "DELETE",
          cookie: reporterCookie,
        })
      ).status
    ).toBe(403);
    expect(
      (
        await call(`${base}/merge_requests/${conflictIid}`, {
          method: "DELETE",
          cookie: ownerCookie,
        })
      ).status
    ).toBe(204);
    expect(
      (
        await call(`${base}/merge_requests/${conflictIid}`, {
          cookie: ownerCookie,
        })
      ).status
    ).toBe(404);
  });
});
