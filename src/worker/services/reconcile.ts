import { and, desc, eq, inArray, isNull, lt, notLike, or } from "drizzle-orm";
import type { Database } from "@db/client";
import { mergeRequests, projects } from "@db/schema";
import { WorkerGitStorage } from "@worker/artifacts/worker-storage";
import type { GitStorage } from "@worker/artifacts";
import { refreshRepositoryRefs } from "./repository";

function isFakeArtifactsRemote(remote: string | null): boolean {
  if (!remote) return false;
  try {
    return new URL(remote).hostname === "fake-artifacts.local";
  } catch {
    return false;
  }
}

export async function reconcileStaleProjects(
  db: Database,
  storage: GitStorage
): Promise<void> {
  const liveStorage = storage instanceof WorkerGitStorage;
  const nonFakeCondition = liveStorage
    ? or(
        isNull(projects.artifactsRemote),
        notLike(projects.artifactsRemote, "https://fake-artifacts.local/%")
      )
    : undefined;
  const cutoff = new Date(Date.now() - 10 * 60 * 1_000);
  const stale = await db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.provisioningState, "ready"),
        isNull(projects.archivedAt),
        nonFakeCondition,
        or(isNull(projects.lastSyncedAt), lt(projects.lastSyncedAt, cutoff))
      )
    )
    .orderBy(desc(projects.updatedAt))
    .limit(10);

  const openMrProjects = await db
    .selectDistinct({ projectId: mergeRequests.projectId })
    .from(mergeRequests)
    .where(eq(mergeRequests.state, "opened"))
    .limit(10);

  const byId = new Map(stale.map((project) => [project.id, project]));
  if (openMrProjects.length > 0) {
    const openIds = new Set(openMrProjects.map((row) => row.projectId));
    const extra = await db
      .select()
      .from(projects)
      .where(
        and(
          inArray(projects.id, [...openIds]),
          eq(projects.provisioningState, "ready"),
          isNull(projects.archivedAt),
          nonFakeCondition,
          or(
            isNull(projects.lastSyncedAt),
            lt(projects.lastSyncedAt, new Date(Date.now() - 2 * 60 * 1_000))
          )
        )
      )
      .limit(10);
    for (const project of extra) {
      if (openIds.has(project.id)) byId.set(project.id, project);
    }
  }

  for (const project of byId.values()) {
    if (liveStorage && isFakeArtifactsRemote(project.artifactsRemote)) {
      continue;
    }
    try {
      await refreshRepositoryRefs(db, storage, project);
    } catch (error) {
      console.warn("repository_reconcile_failed", {
        projectId: project.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
