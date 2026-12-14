import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  discussions,
  gitRefs,
  mergeRequestApprovals,
  mergeRequestAssignees,
  mergeRequestReviewers,
  mergeRequests,
  milestones,
  notes,
  projects,
  todos,
  user,
  type MergeRequest,
} from "@db/schema";
import { chunkRows, writeBatch } from "@db/batch";
import { likeContains } from "@shared/like";
import {
  atLeast,
  canComment,
  canDeleteBranch,
  canDeleteNote,
  canEditNote,
  canMarkMerged,
  canMergeMergeRequest,
  canReview,
} from "@shared/permissions";
import {
  mergeRequestCreateSchema,
  mergeRequestMergeSchema,
  mergeRequestUpdateSchema,
  noteCreateSchema,
  paginationSchema,
  reviewerStateSchema,
  userIdSchema,
} from "@shared/schemas";
import type { AppEnv } from "@worker/env";
import { getGitStorage } from "@worker/artifacts";
import {
  assertAuthenticated,
  assertProjectWritable,
  assertRole,
  loadProject,
} from "@worker/services/access";
import { recordAudit, recordEvent } from "@worker/services/events";
import { createTodos, notifyMentions } from "@worker/services/todos";
import { allocateIid } from "@worker/services/iid";
import { assertAssignableUsers } from "@worker/services/members";
import { isAncestor } from "@worker/services/merge-detection";
import {
  findMergeBase,
  getFilePatch,
  listChangedFiles,
} from "@worker/services/diff";
import {
  resolveBranchSha,
  toCommitInput,
  upsertCommits,
  validatePath,
} from "@worker/services/repository";
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  readJson,
  readQuery,
} from "@worker/lib/errors";

export const mergeRequestRoutes = new Hono<AppEnv>();

const mrListQuery = paginationSchema.extend({
  state: z.enum(["opened", "merged", "closed", "all"]).default("opened"),
  q: z.string().trim().max(200).optional(), // truncated to 48 bytes before LIKE
  author: userIdSchema.optional(),
  assignee: userIdSchema.optional(),
  reviewer: userIdSchema.optional(),
});

const diffFileQuery = z.object({
  path: z.string().min(1).max(4096),
  oldPath: z.string().max(4096).optional(),
});

function safeUser(row: {
  id: string;
  name: string;
  username: string | null;
  displayUsername: string | null;
  image: string | null;
}) {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    displayUsername: row.displayUsername,
    image: row.image,
  };
}

async function getMrRow(c: Context<AppEnv>, iid: number) {
  const project = c.get("project");
  const [row] = await c
    .get("db")
    .select({
      mr: mergeRequests,
      author: {
        id: user.id,
        name: user.name,
        username: user.username,
        displayUsername: user.displayUsername,
        image: user.image,
      },
      milestone: {
        id: milestones.id,
        title: milestones.title,
        state: milestones.state,
      },
    })
    .from(mergeRequests)
    .innerJoin(user, eq(mergeRequests.authorId, user.id))
    .leftJoin(milestones, eq(mergeRequests.milestoneId, milestones.id))
    .where(
      and(eq(mergeRequests.projectId, project.id), eq(mergeRequests.iid, iid))
    )
    .limit(1);
  if (!row) throw notFound("Merge request not found");
  return {
    mr: row.mr,
    author: safeUser(row.author),
    milestone: row.milestone?.id
      ? {
          id: row.milestone.id,
          title: row.milestone.title,
          state: row.milestone.state,
        }
      : null,
  };
}

function canEditMr(
  mr: MergeRequest,
  userId: string | undefined,
  role: AppEnv["Variables"]["role"]
): boolean {
  if (!userId) return false;
  if (atLeast(role, "maintainer")) return true;
  return mr.authorId === userId && atLeast(role, "developer");
}

async function loadMrRelations(
  db: AppEnv["Variables"]["db"],
  mr: MergeRequest
) {
  const [assigneeRows, reviewerRows, approvals] = await Promise.all([
    db
      .select({
        person: {
          id: user.id,
          name: user.name,
          username: user.username,
          displayUsername: user.displayUsername,
          image: user.image,
        },
      })
      .from(mergeRequestAssignees)
      .innerJoin(user, eq(mergeRequestAssignees.userId, user.id))
      .where(eq(mergeRequestAssignees.mergeRequestId, mr.id)),
    db
      .select({
        state: mergeRequestReviewers.state,
        requestedAt: mergeRequestReviewers.requestedAt,
        reviewedAt: mergeRequestReviewers.reviewedAt,
        person: {
          id: user.id,
          name: user.name,
          username: user.username,
          displayUsername: user.displayUsername,
          image: user.image,
        },
      })
      .from(mergeRequestReviewers)
      .innerJoin(user, eq(mergeRequestReviewers.userId, user.id))
      .where(eq(mergeRequestReviewers.mergeRequestId, mr.id)),
    db
      .select({ userId: mergeRequestApprovals.userId })
      .from(mergeRequestApprovals)
      .where(
        and(
          eq(mergeRequestApprovals.mergeRequestId, mr.id),
          eq(mergeRequestApprovals.sha, mr.headSha ?? "")
        )
      ),
  ]);
  return {
    assignees: assigneeRows.map((row) => safeUser(row.person)),
    reviewers: reviewerRows.map((row) => ({
      ...safeUser(row.person),
      state: row.state,
      requestedAt: row.requestedAt,
      reviewedAt: row.reviewedAt,
    })),
    approvalCount: approvals.length,
  };
}

async function loadMrView(c: Context<AppEnv>, iid: number) {
  const row = await getMrRow(c, iid);
  const db = c.get("db");
  const project = c.get("project");
  const role = c.get("role");
  const session = c.get("session");
  const relations = await loadMrRelations(db, row.mr);
  const refs = await db
    .select()
    .from(gitRefs)
    .where(
      and(
        eq(gitRefs.projectId, project.id),
        inArray(gitRefs.refName, [
          `refs/heads/${row.mr.sourceBranch}`,
          `refs/heads/${row.mr.targetBranch}`,
        ])
      )
    );
  const sourceRef = refs.find(
    (ref) => ref.refName === `refs/heads/${row.mr.sourceBranch}`
  );
  const targetRef = refs.find(
    (ref) => ref.refName === `refs/heads/${row.mr.targetBranch}`
  );
  const isAuthor = row.mr.authorId === session?.user.id;
  const archived = Boolean(project.archivedAt || c.get("group").archivedAt);
  const sourceBranchExists = Boolean(sourceRef && !sourceRef.deletedAt);
  return {
    mergeRequest: {
      id: row.mr.id,
      iid: row.mr.iid,
      title: row.mr.title,
      description: row.mr.description,
      state: row.mr.state,
      draft: row.mr.draft,
      sourceBranch: row.mr.sourceBranch,
      targetBranch: row.mr.targetBranch,
      baseSha: row.mr.baseSha,
      headSha: row.mr.headSha,
      targetSha: row.mr.targetSha,
      sourceSha: sourceRef?.sha ?? row.mr.headSha,
      currentTargetSha: targetRef?.sha ?? row.mr.targetSha,
      sourceBranchExists,
      mergeCommitSha: row.mr.mergeCommitSha,
      mergeDetection: row.mr.mergeDetection,
      mergedAt: row.mr.mergedAt,
      closedAt: row.mr.closedAt,
      createdAt: row.mr.createdAt,
      updatedAt: row.mr.updatedAt,
      author: row.author,
      milestone: row.milestone,
      assignees: relations.assignees,
      reviewers: relations.reviewers,
      approvalCount: relations.approvalCount,
      canEdit:
        row.mr.state === "merged"
          ? atLeast(role, "maintainer") && !archived
          : canEditMr(row.mr, session?.user.id, role),
      canDelete:
        canEditMr(row.mr, session?.user.id, role) &&
        !archived &&
        row.mr.state !== "merged",
      canReview: canReview(role) && !isAuthor && row.mr.state === "opened",
      canMerge:
        canMergeMergeRequest(role) && row.mr.state === "opened" && !archived,
      canMarkMerged: canMarkMerged(role) && row.mr.state !== "merged",
      canDeleteSourceBranch:
        canDeleteBranch(role) &&
        !archived &&
        sourceBranchExists &&
        row.mr.sourceBranch !== project.defaultBranch,
      approvalFromViewer: relations.reviewers.some(
        (reviewer) =>
          reviewer.id === session?.user.id && reviewer.state === "approved"
      ),
    },
  };
}

async function validateMrRelations(
  db: AppEnv["Variables"]["db"],
  project: AppEnv["Variables"]["project"],
  input: {
    assigneeIds?: string[];
    reviewerIds?: string[];
    milestoneId?: string | null;
  },
  authorId?: string
) {
  if (input.assigneeIds) {
    await assertAssignableUsers(db, project, input.assigneeIds, "reporter");
  }
  if (input.reviewerIds) {
    if (authorId && input.reviewerIds.includes(authorId)) {
      throw badRequest("You cannot request a review from the author");
    }
    await assertAssignableUsers(db, project, input.reviewerIds, "developer");
  }
  if (input.milestoneId) {
    const [milestone] = await db
      .select({ id: milestones.id })
      .from(milestones)
      .where(
        and(
          eq(milestones.id, input.milestoneId),
          eq(milestones.projectId, project.id)
        )
      )
      .limit(1);
    if (!milestone)
      throw badRequest("Milestone does not belong to this project");
  }
}

mergeRequestRoutes.get(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests",
  loadProject,
  async (c) => {
    assertRole(c, "reporter");
    const project = c.get("project");
    const query = readQuery(c, mrListQuery);
    const db = c.get("db");
    const conditions: SQL[] = [eq(mergeRequests.projectId, project.id)];
    if (query.state !== "all")
      conditions.push(eq(mergeRequests.state, query.state));
    if (query.q) {
      const pattern = likeContains(query.q);
      conditions.push(
        or(
          sql`${mergeRequests.title} LIKE ${pattern} ESCAPE '\\'`,
          sql`${mergeRequests.description} LIKE ${pattern} ESCAPE '\\'`
        )!
      );
    }
    if (query.author) conditions.push(eq(mergeRequests.authorId, query.author));
    if (query.assignee) {
      conditions.push(
        inArray(
          mergeRequests.id,
          db
            .select({ id: mergeRequestAssignees.mergeRequestId })
            .from(mergeRequestAssignees)
            .where(eq(mergeRequestAssignees.userId, query.assignee))
        )
      );
    }
    if (query.reviewer) {
      conditions.push(
        inArray(
          mergeRequests.id,
          db
            .select({ id: mergeRequestReviewers.mergeRequestId })
            .from(mergeRequestReviewers)
            .where(eq(mergeRequestReviewers.userId, query.reviewer))
        )
      );
    }
    const where = and(...conditions);

    const [rows, [totalRow]] = await Promise.all([
      db
        .select({
          mr: mergeRequests,
          author: {
            id: user.id,
            name: user.name,
            username: user.username,
            displayUsername: user.displayUsername,
            image: user.image,
          },
          milestone: {
            id: milestones.id,
            title: milestones.title,
            state: milestones.state,
          },
        })
        .from(mergeRequests)
        .innerJoin(user, eq(mergeRequests.authorId, user.id))
        .leftJoin(milestones, eq(mergeRequests.milestoneId, milestones.id))
        .where(where)
        .orderBy(desc(mergeRequests.updatedAt))
        .limit(query.perPage)
        .offset((query.page - 1) * query.perPage),
      db.select({ value: count() }).from(mergeRequests).where(where),
    ]);

    const mrIds = rows.map((row) => row.mr.id);
    const reviewerRows = mrIds.length
      ? await db
          .select({
            mrId: mergeRequestReviewers.mergeRequestId,
            state: mergeRequestReviewers.state,
            person: {
              id: user.id,
              name: user.name,
              username: user.username,
              displayUsername: user.displayUsername,
              image: user.image,
            },
          })
          .from(mergeRequestReviewers)
          .innerJoin(user, eq(mergeRequestReviewers.userId, user.id))
          .where(inArray(mergeRequestReviewers.mergeRequestId, mrIds))
      : [];
    const approvalRows = mrIds.length
      ? await db
          .select({
            mrId: mergeRequestApprovals.mergeRequestId,
            userId: mergeRequestApprovals.userId,
          })
          .from(mergeRequestApprovals)
          .where(inArray(mergeRequestApprovals.mergeRequestId, mrIds))
      : [];
    const reviewersByMr = new Map<string, typeof reviewerRows>();
    for (const row of reviewerRows) {
      const list = reviewersByMr.get(row.mrId) ?? [];
      list.push(row);
      reviewersByMr.set(row.mrId, list);
    }
    const approvalsByMr = new Map<string, number>();
    for (const row of approvalRows) {
      approvalsByMr.set(row.mrId, (approvalsByMr.get(row.mrId) ?? 0) + 1);
    }

    return c.json({
      mergeRequests: rows.map((row) => ({
        id: row.mr.id,
        iid: row.mr.iid,
        title: row.mr.title,
        state: row.mr.state,
        draft: row.mr.draft,
        sourceBranch: row.mr.sourceBranch,
        targetBranch: row.mr.targetBranch,
        mergeDetection: row.mr.mergeDetection,
        createdAt: row.mr.createdAt,
        updatedAt: row.mr.updatedAt,
        author: safeUser(row.author),
        milestone: row.milestone?.id
          ? {
              id: row.milestone.id,
              title: row.milestone.title,
              state: row.milestone.state,
            }
          : null,
        reviewers: (reviewersByMr.get(row.mr.id) ?? []).map((reviewer) => ({
          ...safeUser(reviewer.person),
          state: reviewer.state,
        })),
        approvalCount: approvalsByMr.get(row.mr.id) ?? 0,
      })),
      total: totalRow?.value ?? 0,
      page: query.page,
      perPage: query.perPage,
    });
  }
);

mergeRequestRoutes.post(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    assertRole(c, "developer");
    assertProjectWritable(c);
    const project = c.get("project");
    const input = await readJson(c, mergeRequestCreateSchema);
    if (input.sourceBranch === input.targetBranch) {
      throw badRequest("Source and target branches must differ");
    }
    const db = c.get("db");
    const storage = getGitStorage(c.env);
    const sourceSha = await resolveBranchSha(db, project, input.sourceBranch);
    const targetSha = await resolveBranchSha(db, project, input.targetBranch);
    if (!sourceSha) throw badRequest("Source branch does not exist");
    if (!targetSha) throw badRequest("Target branch does not exist");
    if (await isAncestor(db, storage, project, sourceSha, targetSha)) {
      throw conflict("Source branch has no commits ahead of the target");
    }
    await validateMrRelations(db, project, input, session.user.id);
    const base = await findMergeBase(storage, project, sourceSha, targetSha);

    const iid = await allocateIid(db, project.id);
    const mergeRequestId = crypto.randomUUID();
    const assignees = [...new Set(input.assigneeIds ?? [])];
    const reviewerIds = [...new Set(input.reviewerIds ?? [])];
    const [createdRows] = await writeBatch(db, [
      db
        .insert(mergeRequests)
        .values({
          id: mergeRequestId,
          projectId: project.id,
          iid,
          title: input.title,
          description: input.description,
          sourceBranch: input.sourceBranch,
          targetBranch: input.targetBranch,
          baseSha: base.sha,
          headSha: sourceSha,
          targetSha,
          authorId: session.user.id,
          milestoneId: input.milestoneId ?? null,
          draft: input.draft,
        })
        .returning(),
      ...chunkRows(assignees, 40).map((chunk) =>
        db
          .insert(mergeRequestAssignees)
          .values(chunk.map((userId) => ({ mergeRequestId, userId })))
      ),
      ...chunkRows(reviewerIds, 15).map((chunk) =>
        db.insert(mergeRequestReviewers).values(
          chunk.map((userId) => ({
            mergeRequestId,
            userId,
            requestedById: session.user.id,
          }))
        )
      ),
    ]);
    const mr = (createdRows as MergeRequest[])[0];
    if (!mr) throw new Error("Could not create merge request");

    await recordEvent(db, {
      projectId: project.id,
      groupId: project.groupId,
      actorId: session.user.id,
      action: "mr.opened",
      targetType: "merge_request",
      targetId: mr.id,
      targetIid: mr.iid,
      metadata: { title: mr.title },
    });
    await createTodos(db, {
      userIds: assignees,
      actorId: session.user.id,
      projectId: project.id,
      action: "assigned",
      targetType: "merge_request",
      targetId: mr.id,
      targetIid: mr.iid,
    });
    await createTodos(db, {
      userIds: reviewerIds,
      actorId: session.user.id,
      projectId: project.id,
      action: "review_requested",
      targetType: "merge_request",
      targetId: mr.id,
      targetIid: mr.iid,
    });

    return c.json({ ...(await loadMrView(c, mr.iid)) }, 201);
  }
);

mergeRequestRoutes.get(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid",
  loadProject,
  async (c) => {
    assertRole(c, "reporter");
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    return c.json(await loadMrView(c, iid));
  }
);

mergeRequestRoutes.patch(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    if (row.mr.state === "merged") {
      if (!atLeast(c.get("role"), "maintainer")) {
        throw forbidden(
          "Merged merge requests can only be updated by maintainers"
        );
      }
    } else if (!canEditMr(row.mr, session.user.id, c.get("role"))) {
      throw forbidden();
    }
    assertProjectWritable(c);
    const input = await readJson(c, mergeRequestUpdateSchema);
    if (
      row.mr.state === "merged" &&
      (input.targetBranch !== undefined ||
        input.reviewerIds !== undefined ||
        input.draft !== undefined)
    ) {
      throw conflict(
        "Target branch, reviewers, and draft state cannot be changed after a merge request is merged"
      );
    }
    const db = c.get("db");
    const project = c.get("project");
    await validateMrRelations(db, project, input, row.mr.authorId);

    const targetChanged =
      Boolean(input.targetBranch) && input.targetBranch !== row.mr.targetBranch;
    let nextTargetSha: string | null = null;
    let nextBaseSha: string | null = null;
    if (targetChanged && input.targetBranch) {
      if (input.targetBranch === row.mr.sourceBranch) {
        throw badRequest("Source and target branches must differ");
      }
      nextTargetSha = await resolveBranchSha(db, project, input.targetBranch);
      if (!nextTargetSha) throw badRequest("Target branch does not exist");
      if (row.mr.headSha) {
        nextBaseSha = (
          await findMergeBase(
            getGitStorage(c.env),
            project,
            row.mr.headSha,
            nextTargetSha
          )
        ).sha;
      }
    }

    const assigneeIds = input.assigneeIds
      ? [...new Set(input.assigneeIds)]
      : null;
    const reviewerIds = input.reviewerIds
      ? [...new Set(input.reviewerIds)]
      : null;
    const previousAssignees = assigneeIds
      ? (
          await db
            .select({ userId: mergeRequestAssignees.userId })
            .from(mergeRequestAssignees)
            .where(eq(mergeRequestAssignees.mergeRequestId, row.mr.id))
        ).map((r) => r.userId)
      : [];
    const previousReviewers = reviewerIds
      ? (
          await db
            .select({ userId: mergeRequestReviewers.userId })
            .from(mergeRequestReviewers)
            .where(eq(mergeRequestReviewers.mergeRequestId, row.mr.id))
        ).map((r) => r.userId)
      : [];
    await writeBatch(db, [
      db
        .update(mergeRequests)
        .set({
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.description === undefined
            ? {}
            : { description: input.description }),
          ...(input.targetBranch === undefined
            ? {}
            : { targetBranch: input.targetBranch }),
          ...(targetChanged
            ? { targetSha: nextTargetSha, baseSha: nextBaseSha }
            : {}),
          ...(input.milestoneId === undefined
            ? {}
            : { milestoneId: input.milestoneId }),
          ...(input.draft === undefined ? {} : { draft: input.draft }),
          updatedAt: new Date(),
        })
        .where(eq(mergeRequests.id, row.mr.id)),
      ...(assigneeIds
        ? [
            db
              .delete(mergeRequestAssignees)
              .where(eq(mergeRequestAssignees.mergeRequestId, row.mr.id)),
            ...chunkRows(assigneeIds, 40).map((chunk) =>
              db.insert(mergeRequestAssignees).values(
                chunk.map((userId) => ({
                  mergeRequestId: row.mr.id,
                  userId,
                }))
              )
            ),
          ]
        : []),
      ...(reviewerIds
        ? [
            db
              .delete(mergeRequestApprovals)
              .where(eq(mergeRequestApprovals.mergeRequestId, row.mr.id)),
            db
              .delete(mergeRequestReviewers)
              .where(eq(mergeRequestReviewers.mergeRequestId, row.mr.id)),
            ...chunkRows(reviewerIds, 15).map((chunk) =>
              db.insert(mergeRequestReviewers).values(
                chunk.map((userId) => ({
                  mergeRequestId: row.mr.id,
                  userId,
                  requestedById: session.user.id,
                }))
              )
            ),
          ]
        : []),
      ...(targetChanged
        ? [
            db
              .delete(mergeRequestApprovals)
              .where(eq(mergeRequestApprovals.mergeRequestId, row.mr.id)),
            db
              .update(mergeRequestReviewers)
              .set({ state: "pending" as const, reviewedAt: null })
              .where(eq(mergeRequestReviewers.mergeRequestId, row.mr.id)),
          ]
        : []),
    ]);

    await recordEvent(db, {
      projectId: project.id,
      groupId: project.groupId,
      actorId: session.user.id,
      action: "mr.updated",
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
      metadata: { fields: Object.keys(input) },
    });
    if (assigneeIds) {
      const previous = new Set(previousAssignees);
      await createTodos(db, {
        userIds: assigneeIds.filter((userId) => !previous.has(userId)),
        actorId: session.user.id,
        projectId: project.id,
        action: "assigned",
        targetType: "merge_request",
        targetId: row.mr.id,
        targetIid: row.mr.iid,
      });
    }
    if (reviewerIds) {
      const previous = new Set(previousReviewers);
      await createTodos(db, {
        userIds: reviewerIds.filter((userId) => !previous.has(userId)),
        actorId: session.user.id,
        projectId: project.id,
        action: "review_requested",
        targetType: "merge_request",
        targetId: row.mr.id,
        targetIid: row.mr.iid,
      });
    }

    return c.json(await loadMrView(c, iid));
  }
);

mergeRequestRoutes.post(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/close",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    if (!canEditMr(row.mr, session.user.id, c.get("role"))) throw forbidden();
    if (row.mr.state === "merged")
      throw conflict("Merge request is already merged");
    assertProjectWritable(c);
    await c
      .get("db")
      .update(mergeRequests)
      .set({
        state: "closed",
        closedAt: new Date(),
        closedById: session.user.id,
        updatedAt: new Date(),
      })
      .where(eq(mergeRequests.id, row.mr.id));
    await recordEvent(c.get("db"), {
      projectId: c.get("project").id,
      groupId: c.get("project").groupId,
      actorId: session.user.id,
      action: "mr.closed",
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
    });
    return c.json(await loadMrView(c, iid));
  }
);

mergeRequestRoutes.post(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/reopen",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    if (!canEditMr(row.mr, session.user.id, c.get("role"))) throw forbidden();
    if (row.mr.state === "merged")
      throw conflict("Merged merge requests cannot be reopened");
    assertProjectWritable(c);
    await c
      .get("db")
      .update(mergeRequests)
      .set({
        state: "opened",
        closedAt: null,
        closedById: null,
        updatedAt: new Date(),
      })
      .where(eq(mergeRequests.id, row.mr.id));
    await recordEvent(c.get("db"), {
      projectId: c.get("project").id,
      groupId: c.get("project").groupId,
      actorId: session.user.id,
      action: "mr.reopened",
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
    });
    return c.json(await loadMrView(c, iid));
  }
);

mergeRequestRoutes.post(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/merge",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    if (!canMergeMergeRequest(c.get("role"))) throw forbidden();
    assertProjectWritable(c);
    const project = c.get("project");
    if (project.provisioningState !== "ready") {
      throw conflict("Repository is not ready");
    }
    if (row.mr.state === "merged") {
      throw conflict("Merge request is already merged");
    }
    if (row.mr.state !== "opened") {
      throw conflict("Only open merge requests can be merged");
    }
    if (row.mr.draft) {
      throw conflict("Mark this merge request as ready before merging");
    }

    const rawText = await c.req.text();
    let rawInput: unknown = {};
    if (rawText.trim()) {
      try {
        rawInput = JSON.parse(rawText);
      } catch {
        throw badRequest("Request body must be valid JSON");
      }
    }
    const parsed = mergeRequestMergeSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw badRequest("Invalid merge options", parsed.error.issues);
    }
    const input = parsed.data;

    const db = c.get("db");
    const storage = getGitStorage(c.env);
    const refs = await db
      .select()
      .from(gitRefs)
      .where(
        and(
          eq(gitRefs.projectId, project.id),
          inArray(gitRefs.refName, [
            `refs/heads/${row.mr.sourceBranch}`,
            `refs/heads/${row.mr.targetBranch}`,
          ])
        )
      );
    const sourceRef = refs.find(
      (ref) =>
        ref.refName === `refs/heads/${row.mr.sourceBranch}` && !ref.deletedAt
    );
    const targetRef = refs.find(
      (ref) =>
        ref.refName === `refs/heads/${row.mr.targetBranch}` && !ref.deletedAt
    );
    const sourceSha = sourceRef?.sha ?? row.mr.headSha;
    const targetSha = targetRef?.sha;
    if (!sourceSha) throw conflict("Source branch commit is unavailable");
    if (!targetSha) {
      throw conflict(`Target branch "${row.mr.targetBranch}" does not exist`);
    }

    if (await isAncestor(db, storage, project, sourceSha, targetSha)) {
      throw conflict(
        "Source branch has no unmerged commits ahead of the target branch"
      );
    }

    const base = await findMergeBase(storage, project, sourceSha, targetSha);
    if (!base.found) {
      throw conflict(
        "No common ancestor found between source and target branches (this can happen with shallow depth-1 imports). Merge locally and push."
      );
    }

    const defaultMessage = `Merge branch '${row.mr.sourceBranch}' into '${row.mr.targetBranch}' (!${row.mr.iid})\n\n${row.mr.title}`;
    const merged = await storage.mergeBranches(project.artifactsRepoName, {
      sourceSha,
      targetBranch: row.mr.targetBranch,
      targetSha,
      baseSha: base.sha,
      strategy: input.strategy,
      message: input.commitMessage?.trim() || defaultMessage,
      author: {
        name: session.user.name || session.user.username || "User",
        email: session.user.email || "user@localhost",
      },
    });

    const now = new Date();
    await upsertCommits(db, project.id, [toCommitInput(merged.commit)]);
    await writeBatch(db, [
      db
        .update(gitRefs)
        .set({
          sha: merged.sha,
          deletedAt: null,
          lastEventAt: now,
          updatedAt: now,
        })
        .where(eq(gitRefs.id, targetRef.id)),
      db
        .update(projects)
        .set({ lastSyncedAt: now, updatedAt: now })
        .where(eq(projects.id, project.id)),
      db
        .update(mergeRequests)
        .set({
          state: "merged",
          baseSha: base.sha,
          headSha: sourceSha,
          targetSha,
          mergeCommitSha: merged.sha,
          mergeDetection: merged.detection,
          mergedAt: now,
          mergedById: session.user.id,
          updatedAt: now,
        })
        .where(eq(mergeRequests.id, row.mr.id)),
    ]);

    let sourceBranchDeleted = false;
    if (
      input.deleteSourceBranch &&
      sourceRef &&
      row.mr.sourceBranch !== project.defaultBranch
    ) {
      try {
        await storage.deleteRef(
          project.artifactsRepoName,
          sourceRef.refName,
          sourceRef.sha
        );
        await db
          .update(gitRefs)
          .set({ deletedAt: now, lastEventAt: now, updatedAt: now })
          .where(eq(gitRefs.id, sourceRef.id));
        sourceBranchDeleted = true;
        await recordEvent(db, {
          projectId: project.id,
          groupId: project.groupId,
          actorId: session.user.id,
          action: "branch.deleted",
          targetType: "ref",
          targetId: sourceRef.refName,
          metadata: { branch: row.mr.sourceBranch, sha: sourceRef.sha },
        });
      } catch (error) {
        console.warn("mr_merge_delete_source_branch_failed", error);
      }
    }

    const noteBody = sourceBranchDeleted
      ? `Merged into \`${row.mr.targetBranch}\` (${merged.sha.slice(0, 8)}) and deleted branch \`${row.mr.sourceBranch}\`.`
      : `Merged into \`${row.mr.targetBranch}\` (${merged.sha.slice(0, 8)}).`;
    await db.insert(notes).values({
      projectId: project.id,
      noteableType: "merge_request",
      noteableId: row.mr.id,
      authorId: session.user.id,
      body: noteBody,
      system: true,
    });
    await recordEvent(db, {
      projectId: project.id,
      groupId: project.groupId,
      actorId: session.user.id,
      action: "mr.merged",
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
      metadata: { detection: merged.detection, targetSha: merged.sha },
    });

    return c.json({
      ...(await loadMrView(c, iid)),
      sourceBranchDeleted,
    });
  }
);

mergeRequestRoutes.delete(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    if (!canEditMr(row.mr, session.user.id, c.get("role"))) throw forbidden();
    if (row.mr.state === "merged") {
      throw conflict("Merged merge requests cannot be deleted");
    }
    assertProjectWritable(c);
    const db = c.get("db");
    const project = c.get("project");

    await writeBatch(db, [
      db
        .delete(notes)
        .where(
          and(
            eq(notes.noteableType, "merge_request"),
            eq(notes.noteableId, row.mr.id)
          )
        ),
      db
        .delete(discussions)
        .where(
          and(
            eq(discussions.noteableType, "merge_request"),
            eq(discussions.noteableId, row.mr.id)
          )
        ),
      db
        .delete(todos)
        .where(
          and(
            eq(todos.targetType, "merge_request"),
            eq(todos.targetId, row.mr.id)
          )
        ),
      db.delete(mergeRequests).where(eq(mergeRequests.id, row.mr.id)),
    ]);

    await recordEvent(db, {
      projectId: project.id,
      groupId: project.groupId,
      actorId: session.user.id,
      action: "mr.deleted",
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
      metadata: { title: row.mr.title },
    });
    await recordAudit(db, {
      actorId: session.user.id,
      projectId: project.id,
      action: "mr.deleted",
      detail: { iid: row.mr.iid, title: row.mr.title },
      ipAddress: c.req.header("cf-connecting-ip"),
    });

    return c.body(null, 204);
  }
);

mergeRequestRoutes.post(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/mark_merged",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    if (!canMarkMerged(c.get("role"))) throw forbidden();
    assertProjectWritable(c);
    if (row.mr.state === "merged") return c.json(await loadMrView(c, iid));
    const db = c.get("db");
    const [updated] = await db
      .update(mergeRequests)
      .set({
        state: "merged",
        mergeDetection: "manual",
        mergedAt: new Date(),
        mergedById: session.user.id,
        updatedAt: new Date(),
      })
      .where(eq(mergeRequests.id, row.mr.id))
      .returning();
    if (!updated) throw notFound("Merge request not found");
    await db.insert(notes).values({
      projectId: c.get("project").id,
      noteableType: "merge_request",
      noteableId: row.mr.id,
      authorId: session.user.id,
      body: "Marked as merged locally by a maintainer.",
      system: true,
    });
    await recordEvent(db, {
      projectId: c.get("project").id,
      groupId: c.get("project").groupId,
      actorId: session.user.id,
      action: "mr.merged",
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
      metadata: { detection: "manual" },
    });
    return c.json(await loadMrView(c, iid));
  }
);

mergeRequestRoutes.post(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/review",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    if (!canReview(c.get("role"))) throw forbidden();
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    if (row.mr.authorId === session.user.id) {
      throw forbidden("You cannot review your own merge request");
    }
    if (row.mr.state !== "opened") throw conflict("Merge request is not open");
    assertProjectWritable(c);
    const input = await readJson(c, reviewerStateSchema);
    const db = c.get("db");

    await db
      .insert(mergeRequestReviewers)
      .values({
        mergeRequestId: row.mr.id,
        userId: session.user.id,
        state: input.state,
        requestedById: session.user.id,
        reviewedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          mergeRequestReviewers.mergeRequestId,
          mergeRequestReviewers.userId,
        ],
        set: { state: input.state, reviewedAt: new Date() },
      });

    if (input.state === "approved") {
      await db
        .insert(mergeRequestApprovals)
        .values({
          mergeRequestId: row.mr.id,
          userId: session.user.id,
          sha: row.mr.headSha ?? "",
        })
        .onConflictDoUpdate({
          target: [
            mergeRequestApprovals.mergeRequestId,
            mergeRequestApprovals.userId,
          ],
          set: { sha: row.mr.headSha ?? "", createdAt: new Date() },
        });
    } else {
      await db
        .delete(mergeRequestApprovals)
        .where(
          and(
            eq(mergeRequestApprovals.mergeRequestId, row.mr.id),
            eq(mergeRequestApprovals.userId, session.user.id)
          )
        );
    }

    await recordEvent(db, {
      projectId: c.get("project").id,
      groupId: c.get("project").groupId,
      actorId: session.user.id,
      action: "mr.approved",
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
      metadata: { state: input.state },
    });
    return c.json(await loadMrView(c, iid));
  }
);

/* -------------------------------------------------------------------------- */
/* Diff                                                                       */
/* -------------------------------------------------------------------------- */

async function diffContext(c: Context<AppEnv>, iid: number) {
  const row = await getMrRow(c, iid);
  const project = c.get("project");
  const db = c.get("db");
  const storage = getGitStorage(c.env);
  const refs = await db
    .select()
    .from(gitRefs)
    .where(
      and(
        eq(gitRefs.projectId, project.id),
        inArray(gitRefs.refName, [
          `refs/heads/${row.mr.sourceBranch}`,
          `refs/heads/${row.mr.targetBranch}`,
        ])
      )
    );
  const sourceRef = refs.find(
    (ref) =>
      ref.refName === `refs/heads/${row.mr.sourceBranch}` && !ref.deletedAt
  );
  const targetRef = refs.find(
    (ref) =>
      ref.refName === `refs/heads/${row.mr.targetBranch}` && !ref.deletedAt
  );

  // Merged MRs use their frozen base -> head (or merge commit first-parent)
  // snapshot so the changeset remains visible after target moves or source is
  // deleted.
  if (row.mr.state === "merged") {
    if (row.mr.baseSha && row.mr.headSha && row.mr.baseSha !== row.mr.headSha) {
      return {
        row,
        source: row.mr.headSha,
        target: row.mr.targetSha ?? row.mr.baseSha,
        base: { sha: row.mr.baseSha, found: true },
        storage,
        sourceRef,
        targetRef,
      };
    }
    if (row.mr.mergeCommitSha) {
      const mergeCommit = await storage
        .readCommit(project.artifactsRepoName, row.mr.mergeCommitSha)
        .catch(() => null);
      if (mergeCommit && mergeCommit.parents[0]) {
        return {
          row,
          source: mergeCommit.hash,
          target: mergeCommit.parents[0],
          base: { sha: mergeCommit.parents[0], found: true },
          storage,
          sourceRef,
          targetRef,
        };
      }
    }
  }

  const source = sourceRef?.sha ?? row.mr.headSha;
  const target = targetRef?.sha ?? row.mr.targetSha;
  if (!source || !target)
    throw conflict("Branches are not available for diffing");
  const base = await findMergeBase(storage, project, source, target);
  return { row, source, target, base, storage, sourceRef, targetRef };
}

mergeRequestRoutes.get(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/diff",
  loadProject,
  async (c) => {
    assertRole(c, "reporter");
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const { row, source, target, base, storage } = await diffContext(c, iid);
    const changed = await listChangedFiles(
      storage,
      c.get("project"),
      base.sha,
      source
    );
    return c.json({
      baseSha: base.sha,
      headSha: source,
      targetSha: target,
      baseOutdated: !base.found,
      files: changed.files,
      truncated: changed.truncated,
      state: row.mr.state,
    });
  }
);

mergeRequestRoutes.get(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/diff/file",
  loadProject,
  async (c) => {
    assertRole(c, "reporter");
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const query = readQuery(c, diffFileQuery);
    const path = validatePath(query.path);
    if (!path) throw notFound("File not found");
    const oldPath = query.oldPath ? validatePath(query.oldPath) : undefined;
    const { source, base, storage } = await diffContext(c, iid);
    const patch = await getFilePatch(
      storage,
      c.get("project"),
      base.sha,
      source,
      path,
      oldPath
    );
    return c.json({ patch });
  }
);

mergeRequestRoutes.get(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/commits",
  loadProject,
  async (c) => {
    assertRole(c, "reporter");
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const { row, source, base, storage } = await diffContext(c, iid);
    if (source === base.sha) {
      return c.json({ commits: [] });
    }
    let logRef = source;
    if (row.mr.state === "merged" && row.mr.mergeCommitSha === source) {
      const mergeCommit = await storage
        .readCommit(c.get("project").artifactsRepoName, source)
        .catch(() => null);
      if (mergeCommit && mergeCommit.parents.length >= 2) {
        logRef = mergeCommit.parents[1]!;
      }
    }
    const log = await storage.log(c.get("project").artifactsRepoName, {
      ref: logRef,
      limit: 100,
    });
    const baseIndex = log.findIndex((commit) => commit.hash === base.sha);
    const commits = baseIndex >= 0 ? log.slice(0, baseIndex) : log;
    return c.json({
      commits: commits.map((commit) => ({
        hash: commit.hash,
        message: commit.message,
        author: commit.author,
        committedAt: new Date(commit.committedAt * 1_000).toISOString(),
      })),
    });
  }
);

/* -------------------------------------------------------------------------- */
/* Notes                                                                      */
/* -------------------------------------------------------------------------- */

function noteView(
  row: typeof notes.$inferSelect,
  author: ReturnType<typeof safeUser> | null
) {
  return {
    id: row.id,
    body: row.body,
    system: row.system,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    author,
  };
}

mergeRequestRoutes.get(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/notes",
  loadProject,
  async (c) => {
    assertRole(c, "reporter");
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    const db = c.get("db");
    const notesRows = await db
      .select({
        note: notes,
        author: {
          id: user.id,
          name: user.name,
          username: user.username,
          displayUsername: user.displayUsername,
          image: user.image,
        },
      })
      .from(notes)
      .leftJoin(user, eq(notes.authorId, user.id))
      .where(
        and(
          eq(notes.noteableType, "merge_request"),
          eq(notes.noteableId, row.mr.id)
        )
      )
      .orderBy(asc(notes.createdAt));
    return c.json({
      notes: notesRows.map((item) =>
        noteView(item.note, item.author ? safeUser(item.author) : null)
      ),
    });
  }
);

mergeRequestRoutes.post(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/notes",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    assertRole(c, "reporter");
    if (!canComment(c.get("role"))) throw forbidden();
    assertProjectWritable(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    const input = await readJson(c, noteCreateSchema);
    const db = c.get("db");
    const [note] = await db
      .insert(notes)
      .values({
        projectId: c.get("project").id,
        noteableType: "merge_request",
        noteableId: row.mr.id,
        authorId: session.user.id,
        body: input.body,
      })
      .returning();
    if (!note) throw new Error("Could not create comment");
    await recordEvent(db, {
      projectId: c.get("project").id,
      groupId: c.get("project").groupId,
      actorId: session.user.id,
      action: "mr.comment",
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
    });
    await notifyMentions(db, {
      body: input.body,
      actorId: session.user.id,
      project: c.get("project"),
      targetType: "merge_request",
      targetId: row.mr.id,
      targetIid: row.mr.iid,
      noteId: note.id,
      requireReporter: true,
    });
    return c.json(
      {
        note: noteView(note, {
          id: session.user.id,
          name: session.user.name,
          username: session.user.username ?? null,
          displayUsername: session.user.displayUsername ?? null,
          image: session.user.image ?? null,
        }),
      },
      201
    );
  }
);

mergeRequestRoutes.patch(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/notes/:noteId",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    assertRole(c, "reporter");
    assertProjectWritable(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    const noteId = c.req.param("noteId");
    const input = await readJson(c, noteCreateSchema);
    const db = c.get("db");
    const [note] = await db
      .select()
      .from(notes)
      .where(
        and(
          eq(notes.id, noteId),
          eq(notes.noteableType, "merge_request"),
          eq(notes.noteableId, row.mr.id)
        )
      )
      .limit(1);
    if (!note) throw notFound("Comment not found");
    if (note.system) {
      throw forbidden("System notes cannot be edited");
    }
    if (!canEditNote(c.get("role"), note.authorId === session.user.id)) {
      throw forbidden();
    }
    const [updated] = await db
      .update(notes)
      .set({ body: input.body, updatedAt: new Date() })
      .where(eq(notes.id, note.id))
      .returning();
    return c.json({
      note: noteView(updated ?? note, {
        id: session.user.id,
        name: session.user.name,
        username: session.user.username ?? null,
        displayUsername: session.user.displayUsername ?? null,
        image: session.user.image ?? null,
      }),
    });
  }
);

mergeRequestRoutes.delete(
  "/groups/:groupSlug/projects/:projectSlug/merge_requests/:iid/notes/:noteId",
  loadProject,
  async (c) => {
    const session = assertAuthenticated(c);
    assertRole(c, "reporter");
    assertProjectWritable(c);
    const iid = Number(c.req.param("iid"));
    if (!Number.isInteger(iid) || iid < 1) {
      throw notFound("Merge request not found");
    }
    const row = await getMrRow(c, iid);
    const noteId = c.req.param("noteId");
    const db = c.get("db");
    const [note] = await db
      .select()
      .from(notes)
      .where(
        and(
          eq(notes.id, noteId),
          eq(notes.noteableType, "merge_request"),
          eq(notes.noteableId, row.mr.id)
        )
      )
      .limit(1);
    if (!note) throw notFound("Comment not found");
    if (note.system) {
      throw forbidden("System notes cannot be deleted");
    }
    if (!canDeleteNote(c.get("role"), note.authorId === session.user.id)) {
      throw forbidden();
    }
    await db.delete(notes).where(eq(notes.id, note.id));
    return c.body(null, 204);
  }
);
