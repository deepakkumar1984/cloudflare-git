import { and, count, desc, eq, sql, type SQL } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { groups, projects, todos, user } from "@db/schema";
import type { AppEnv } from "@worker/env";
import {
  assertAuthenticated,
  isCodeProjectSql,
  isViewableProjectSql,
} from "@worker/services/access";
import { notFound, readQuery } from "@worker/lib/errors";

export const todoRoutes = new Hono<AppEnv>();

const listQuery = z.object({
  state: z.enum(["pending", "done", "all"]).optional().default("pending"),
});

/**
 * Hides to-dos that point at a confidential issue or merge request the viewer
 * cannot open. Uses constant-parameter subqueries to stay under D1 limits.
 */
function readableTodoSql(session: AppEnv["Variables"]["session"]): SQL {
  const canReadCode = isCodeProjectSql(todos.projectId, session);
  return sql`(
    ${canReadCode}
    or (
      ${todos.targetType} != 'merge_request'
      and not (
        ${todos.targetType} = 'issue'
        and ${todos.targetId} in (select id from issues where confidential = 1)
      )
    )
  )`;
}

todoRoutes.get("/todos", async (c) => {
  const session = assertAuthenticated(c);
  const db = c.get("db");
  const query = readQuery(c, listQuery);
  const scope = and(
    eq(todos.userId, session.user.id),
    isViewableProjectSql(todos.projectId, session),
    readableTodoSql(session)
  );

  const rows = await db
    .select({
      todo: todos,
      actor: user,
      project: {
        slug: projects.slug,
        name: projects.name,
        groupSlug: groups.slug,
      },
    })
    .from(todos)
    .leftJoin(user, eq(todos.actorId, user.id))
    .innerJoin(projects, eq(todos.projectId, projects.id))
    .innerJoin(groups, eq(projects.groupId, groups.id))
    .where(
      query.state === "all" ? scope : and(scope, eq(todos.state, query.state))
    )
    .orderBy(desc(todos.createdAt))
    .limit(50);

  const [pendingRow] = await db
    .select({ value: count() })
    .from(todos)
    .where(and(scope, eq(todos.state, "pending")));

  return c.json({
    todos: rows.map((row) => ({
      ...row.todo,
      actor: row.actor
        ? {
            id: row.actor.id,
            name: row.actor.name,
            username: row.actor.username,
            image: row.actor.image,
          }
        : null,
      project: row.project,
    })),
    pendingCount: pendingRow?.value ?? 0,
  });
});

todoRoutes.get("/todos/count", async (c) => {
  const session = assertAuthenticated(c);
  const db = c.get("db");
  const [row] = await db
    .select({ value: count() })
    .from(todos)
    .where(
      and(
        eq(todos.userId, session.user.id),
        isViewableProjectSql(todos.projectId, session),
        eq(todos.state, "pending"),
        readableTodoSql(session)
      )
    );
  return c.json({ count: row?.value ?? 0 });
});

async function setState(
  c: Context<AppEnv>,
  todoId: string,
  state: "pending" | "done"
) {
  const session = assertAuthenticated(c);
  const db = c.get("db");
  const updated = await db
    .update(todos)
    .set({ state, updatedAt: new Date() })
    .where(
      and(
        eq(todos.id, todoId),
        eq(todos.userId, session.user.id),
        isViewableProjectSql(todos.projectId, session),
        readableTodoSql(session)
      )
    )
    .returning({ id: todos.id });
  const row = updated[0];
  if (!row) throw notFound("To-do not found");
  return c.json({ id: row.id, state });
}

todoRoutes.post("/todos/:todoId/done", async (c) =>
  setState(c, c.req.param("todoId"), "done")
);
todoRoutes.post("/todos/:todoId/pending", async (c) =>
  setState(c, c.req.param("todoId"), "pending")
);

todoRoutes.post("/todos/done-all", async (c) => {
  const session = assertAuthenticated(c);
  const db = c.get("db");
  const updated = await db
    .update(todos)
    .set({ state: "done", updatedAt: new Date() })
    .where(
      and(
        eq(todos.userId, session.user.id),
        eq(todos.state, "pending"),
        isViewableProjectSql(todos.projectId, session),
        readableTodoSql(session)
      )
    )
    .returning({ id: todos.id });
  return c.json({ updated: updated.length });
});
