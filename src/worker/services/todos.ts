import { and, eq, inArray, sql } from "drizzle-orm";
import { chunkRows } from "@db/batch";
import type { Database } from "@db/client";
import { todos, user, type Project } from "@db/schema";
import { MAX_MENTIONS_PER_NOTE } from "@shared/constants";

export type TodoAction = "assigned" | "review_requested" | "mentioned";
export type TodoTarget = "issue" | "merge_request";

interface TodoInput {
  userIds: string[];
  actorId: string;
  projectId: string;
  action: TodoAction;
  targetType: TodoTarget;
  targetId: string;
  targetIid: number;
  noteId?: string | null;
}

/**
 * Creates one pending to-do per user, skipping the actor and any user who
 * already has a pending to-do for the same target and action.
 */
export async function createTodos(
  db: Database,
  input: TodoInput
): Promise<void> {
  const recipients = [...new Set(input.userIds)].filter(
    (userId) => userId !== input.actorId
  );
  if (recipients.length === 0) return;

  const already = new Set<string>();
  for (const chunk of chunkRows(recipients, 50)) {
    const existing = await db
      .select({ userId: todos.userId })
      .from(todos)
      .where(
        and(
          eq(todos.projectId, input.projectId),
          eq(todos.targetType, input.targetType),
          eq(todos.targetId, input.targetId),
          eq(todos.action, input.action),
          eq(todos.state, "pending"),
          inArray(todos.userId, chunk)
        )
      );
    for (const row of existing) already.add(row.userId);
  }
  const fresh = recipients.filter((userId) => !already.has(userId));
  if (fresh.length === 0) return;

  // Each todo row binds 8 columns (+ id/state/timestamps defaults = <=11); 8 rows stay under D1's 100-param cap.
  for (const chunk of chunkRows(fresh, 8)) {
    await db.insert(todos).values(
      chunk.map((userId) => ({
        userId,
        projectId: input.projectId,
        actorId: input.actorId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        targetIid: input.targetIid,
        noteId: input.noteId ?? null,
      }))
    );
  }
}

const MENTION_RE = /@([a-z0-9][a-z0-9._-]{1,30})/gi;

/**
 * Parses @username mentions from a comment body and notifies the mentioned
 * users who have permission to view the target resource.
 */
export async function notifyMentions(
  db: Database,
  input: {
    body: string;
    actorId: string;
    project: Project;
    targetType: TodoTarget;
    targetId: string;
    targetIid: number;
    noteId: string;
    requireReporter?: boolean;
  }
): Promise<void> {
  const tokens = [
    ...new Set(
      [...input.body.matchAll(MENTION_RE)].map((match) =>
        match[1]!.toLowerCase()
      )
    ),
  ].slice(0, MAX_MENTIONS_PER_NOTE);
  if (tokens.length === 0) return;

  const membershipPredicate = input.requireReporter
    ? sql`(
        ${user.isAdmin} = 1
        or ${user.id} in (
          select user_id from project_members
          where project_id = ${input.project.id}
            and role in ('reporter', 'developer', 'maintainer', 'owner')
        )
        or ${user.id} in (
          select user_id from group_members
          where group_id = ${input.project.groupId}
            and role in ('reporter', 'developer', 'maintainer', 'owner')
        )
      )`
    : sql`(
        ${user.isAdmin} = 1
        or ${user.id} in (
          select user_id from project_members
          where project_id = ${input.project.id}
        )
        or ${user.id} in (
          select user_id from group_members
          where group_id = ${input.project.groupId}
        )
      )`;

  const mentioned = await db
    .select({ id: user.id })
    .from(user)
    .where(and(inArray(user.username, tokens), membershipPredicate));
  if (mentioned.length === 0) return;

  await createTodos(db, {
    userIds: mentioned.map((row) => row.id),
    actorId: input.actorId,
    projectId: input.project.id,
    action: "mentioned",
    targetType: input.targetType,
    targetId: input.targetId,
    targetIid: input.targetIid,
    noteId: input.noteId,
  });
}
