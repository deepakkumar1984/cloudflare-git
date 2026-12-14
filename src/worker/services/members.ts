import { eq } from "drizzle-orm";
import type { Database } from "@db/client";
import { groupMembers, projectMembers, type Project } from "@db/schema";
import type { Role } from "@shared/constants";
import { atLeast, maxRole } from "@shared/permissions";
import { badRequest } from "@worker/lib/errors";

export async function getProjectMemberIds(
  db: Database,
  project: Project,
  minRole?: Role
): Promise<Set<string>> {
  const [groupRows, projectRows] = await Promise.all([
    db
      .select({ userId: groupMembers.userId, role: groupMembers.role })
      .from(groupMembers)
      .where(eq(groupMembers.groupId, project.groupId)),
    db
      .select({ userId: projectMembers.userId, role: projectMembers.role })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, project.id)),
  ]);
  const rolesByUser = new Map<string, Role>();
  for (const row of [...groupRows, ...projectRows]) {
    const merged = maxRole(rolesByUser.get(row.userId), row.role);
    if (merged) rolesByUser.set(row.userId, merged);
  }
  const allowed = new Set<string>();
  for (const [userId, role] of rolesByUser) {
    if (!minRole || atLeast(role, minRole)) {
      allowed.add(userId);
    }
  }
  return allowed;
}

export async function assertAssignableUsers(
  db: Database,
  project: Project,
  userIds: string[],
  minRole?: Role
): Promise<void> {
  if (userIds.length === 0) return;
  const allowed = await getProjectMemberIds(db, project, minRole);
  const invalid = userIds.filter((id) => !allowed.has(id));
  if (invalid.length > 0) {
    throw badRequest(
      minRole
        ? `One or more users do not have the required ${minRole} access on this project`
        : "One or more users are not members of this project"
    );
  }
}
