import { and, desc, eq, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  events,
  groupMembers,
  groups,
  issueAssignees,
  issues,
  mergeRequestReviewers,
  mergeRequests,
  projects,
  user,
} from "@db/schema";
import { useFakeArtifacts } from "@worker/artifacts";
import type { AppEnv } from "@worker/env";
import {
  assertAuthenticated,
  isCodeProjectSql,
  isViewableProjectSql,
} from "@worker/services/access";
import {
  presentActivityMetadata,
  readableActivitySql,
} from "@worker/services/events";
import { ensurePersonalGroup } from "@worker/services/personal-groups";
import { unauthorized } from "@worker/lib/errors";

export const meRoutes = new Hono<AppEnv>();

function safeUser(row: typeof user.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    image: row.image,
    username: row.username,
    displayUsername: row.displayUsername,
    isAdmin: row.isAdmin,
    createdAt: row.createdAt,
  };
}

meRoutes.get("/me", async (c) => {
  const session = assertAuthenticated(c);
  const db = c.get("db");
  const [record] = await db
    .select()
    .from(user)
    .where(eq(user.id, session.user.id))
    .limit(1);
  if (!record) throw unauthorized();

  await ensurePersonalGroup(db, record);

  const memberships = await db
    .select({ group: groups, role: groupMembers.role })
    .from(groupMembers)
    .innerJoin(groups, eq(groupMembers.groupId, groups.id))
    .where(eq(groupMembers.userId, record.id))
    .orderBy(desc(groups.personal), groups.name);

  return c.json({
    user: safeUser(record),
    artifactsFake: useFakeArtifacts(c.env),
    groups: memberships.map(({ group, role }) => ({
      id: group.id,
      slug: group.slug,
      name: group.name,
      description: group.description,
      visibility: group.visibility,
      personal: group.personal,
      archivedAt: group.archivedAt,
      role,
    })),
  });
});

meRoutes.get("/dashboard", async (c) => {
  const session = assertAuthenticated(c);
  const db = c.get("db");

  const assignedVisibility = or(
    eq(issues.confidential, false),
    isCodeProjectSql(issues.projectId, session)
  )!;
  const activityCanReadCode = sql<number>`case when ${isCodeProjectSql(
    events.projectId,
    session
  )} then 1 else 0 end`;

  const [assignedIssues, reviewRequests, recentProjects, activity] =
    await Promise.all([
      db
        .select({
          iid: issues.iid,
          title: issues.title,
          state: issues.state,
          updatedAt: issues.updatedAt,
          projectSlug: projects.slug,
          projectName: projects.name,
          groupSlug: groups.slug,
          confidential: issues.confidential,
        })
        .from(issueAssignees)
        .innerJoin(issues, eq(issueAssignees.issueId, issues.id))
        .innerJoin(projects, eq(issues.projectId, projects.id))
        .innerJoin(groups, eq(projects.groupId, groups.id))
        .where(
          and(
            eq(issueAssignees.userId, session.user.id),
            eq(issues.state, "opened"),
            isViewableProjectSql(issues.projectId, session),
            assignedVisibility
          )
        )
        .orderBy(desc(issues.updatedAt))
        .limit(12),
      db
        .select({
          iid: mergeRequests.iid,
          title: mergeRequests.title,
          state: mergeRequests.state,
          updatedAt: mergeRequests.updatedAt,
          projectSlug: projects.slug,
          projectName: projects.name,
          groupSlug: groups.slug,
        })
        .from(mergeRequestReviewers)
        .innerJoin(
          mergeRequests,
          eq(mergeRequestReviewers.mergeRequestId, mergeRequests.id)
        )
        .innerJoin(projects, eq(mergeRequests.projectId, projects.id))
        .innerJoin(groups, eq(projects.groupId, groups.id))
        .where(
          and(
            eq(mergeRequestReviewers.userId, session.user.id),
            eq(mergeRequests.state, "opened"),
            eq(mergeRequestReviewers.state, "pending"),
            isCodeProjectSql(mergeRequests.projectId, session)
          )
        )
        .orderBy(desc(mergeRequests.updatedAt))
        .limit(12),
      db
        .select({
          slug: projects.slug,
          name: projects.name,
          description: projects.description,
          updatedAt: projects.updatedAt,
          groupSlug: groups.slug,
          groupName: groups.name,
        })
        .from(projects)
        .innerJoin(groups, eq(projects.groupId, groups.id))
        .where(isViewableProjectSql(projects.id, session))
        .orderBy(desc(projects.updatedAt))
        .limit(8),
      db
        .select({
          id: events.id,
          action: events.action,
          createdAt: events.createdAt,
          metadata: events.metadata,
          targetIid: events.targetIid,
          projectSlug: projects.slug,
          projectName: projects.name,
          groupSlug: groups.slug,
          actorName: user.name,
          actorUsername: user.username,
          canReadCode: activityCanReadCode,
        })
        .from(events)
        .leftJoin(projects, eq(events.projectId, projects.id))
        .leftJoin(groups, eq(projects.groupId, groups.id))
        .leftJoin(user, eq(events.actorId, user.id))
        .where(
          and(
            isViewableProjectSql(events.projectId, session),
            readableActivitySql(session)
          )
        )
        .orderBy(desc(events.createdAt))
        .limit(20),
    ]);

  return c.json({
    assignedIssues,
    reviewRequests,
    recentProjects,
    activity: activity.map((item) => {
      const { canReadCode, ...visible } = item;
      return {
        ...visible,
        metadata: presentActivityMetadata(
          item.action,
          item.metadata as Record<string, unknown>,
          Boolean(canReadCode)
        ),
      };
    }),
  });
});
