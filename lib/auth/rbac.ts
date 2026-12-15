import type { Role } from "@prisma/client";

export type RbacAction =
  | "agency:update_settings"
  | "agency:update_plan"
  | "client:create"
  | "client:update"
  | "client:delete"
  | "integration:connect"
  | "sync:trigger"
  | "report:generate"
  | "insight:generate"
  | "insight:update_status"
  | "team:manage"
  | "invitation:create"
  | "keywords:manage"
  | "mcp:manage_tokens"
  | "mcp:manage_connections";

export interface RbacActor {
  role: Role;
  isSuperAdmin: boolean;
  agencyId: string | null;
}

const ADMIN_ALLOWED_ACTIONS = new Set<RbacAction>([
  "agency:update_settings",
  "client:create",
  "client:update",
  "client:delete",
  "integration:connect",
  "sync:trigger",
  "report:generate",
  "insight:generate",
  "insight:update_status",
  "team:manage",
  "invitation:create",
  "keywords:manage",
  "mcp:manage_tokens",
  "mcp:manage_connections",
]);

/**
 * Authoritative RBAC matrix for mutating routes:
 * - Only `actor.isSuperAdmin === true` grants platform-wide super-admin privileges.
 * - ADMIN: agency-scoped operational and configuration mutations (never plan changes).
 * - MEMBER: read-only; disallowed on all mutating routes above.
 */
export function canPerformAction(
  actor: RbacActor | null | undefined,
  action: RbacAction,
  targetAgencyId?: string | null
): boolean {
  if (!actor) {
    return false;
  }

  if (actor.isSuperAdmin === true) {
    return true;
  }

  if (actor.role !== "ADMIN") {
    return false;
  }

  if (!ADMIN_ALLOWED_ACTIONS.has(action)) {
    return false;
  }

  if (!actor.agencyId) {
    return false;
  }

  if (targetAgencyId !== undefined && targetAgencyId !== actor.agencyId) {
    return false;
  }

  return true;
}
