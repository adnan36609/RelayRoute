import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { workspaceMembers, workspaces } from "@/db/schema";
import { getSessionUser, type SessionUser } from "@/lib/auth";

export type WorkspaceRole = "MEMBER" | "ADMIN" | "OWNER";

export const WORKSPACE_ROLE_RANK: Record<WorkspaceRole, number> = {
  MEMBER: 1,
  ADMIN: 2,
  OWNER: 3,
};

export interface WorkspaceAccessResult {
  user: SessionUser;
  workspace: typeof workspaces.$inferSelect;
  member: typeof workspaceMembers.$inferSelect;
}

type WorkspaceAccessStatus = 401 | 403 | 404;

export class WorkspaceAccessError extends Error {
  readonly status: WorkspaceAccessStatus;
  readonly code: string;

  constructor(status: WorkspaceAccessStatus, code: string, message?: string) {
    super(message ?? code);
    this.name = "WorkspaceAccessError";
    this.status = status;
    this.code = code;
  }
}

/**
 * Pure role check. Role ranks are monotonic: OWNER satisfies ADMIN and MEMBER,
 * ADMIN satisfies MEMBER, and MEMBER only satisfies MEMBER.
 */
export function hasRequiredRole(
  actualRole: WorkspaceRole,
  minRole: WorkspaceRole,
): boolean {
  return WORKSPACE_ROLE_RANK[actualRole] >= WORKSPACE_ROLE_RANK[minRole];
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * Resolves a workspace by UUID or slug, verifies that the signed-in user is a
 * member, and enforces the minimum role. Throws `WorkspaceAccessError` with a
 * 401, 403, or 404 status when access must be denied.
 */
export async function requireWorkspaceRole(
  workspaceIdOrSlug: string,
  minRole: WorkspaceRole,
): Promise<WorkspaceAccessResult> {
  const user = await getSessionUser();

  if (!user) {
    throw new WorkspaceAccessError(
      401,
      "UNAUTHENTICATED",
      "You must be signed in to access this workspace.",
    );
  }

  const workspaceCondition = isUuid(workspaceIdOrSlug)
    ? eq(workspaces.id, workspaceIdOrSlug)
    : eq(workspaces.slug, workspaceIdOrSlug);

  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(workspaceCondition)
    .limit(1);

  if (!workspace) {
    throw new WorkspaceAccessError(
      404,
      "WORKSPACE_NOT_FOUND",
      "Workspace not found.",
    );
  }

  const [member] = await db
    .select()
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspace.id),
        eq(workspaceMembers.userId, user.id),
      ),
    )
    .limit(1);

  if (!member) {
    throw new WorkspaceAccessError(
      403,
      "NOT_A_MEMBER",
      "You do not have access to this workspace.",
    );
  }

  const actualRole = member.role as WorkspaceRole;

  if (!hasRequiredRole(actualRole, minRole)) {
    throw new WorkspaceAccessError(
      403,
      "INSUFFICIENT_ROLE",
      `This action requires the ${minRole} role.`,
    );
  }

  return { user, workspace, member };
}
