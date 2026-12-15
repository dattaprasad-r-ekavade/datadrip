import type { Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type ClientScope =
  | { mode: "ALL_IN_AGENCY" }
  | { mode: "RESTRICTED"; clientIds: string[] };

export interface AuthContext {
  principalType: "USER" | "MCP_GRANT";
  userId: string | null;
  agencyId: string;
  role: Role | "MCP_CLIENT";
  isSuperAdmin: boolean;
  grantId?: string;
  clientScope: ClientScope;
  allowedTools?: string[];
}

export function createUserAuthContext(input: {
  userId: string;
  agencyId: string;
  role: Role;
  isSuperAdmin: boolean;
}): AuthContext {
  return {
    principalType: "USER",
    userId: input.userId,
    agencyId: input.agencyId,
    role: input.role,
    isSuperAdmin: input.isSuperAdmin === true,
    clientScope: { mode: "ALL_IN_AGENCY" },
  };
}

export function parseClientScope(
  mode: string | null | undefined,
  rawClientIds: unknown
): ClientScope {
  if (mode === "ALL_IN_AGENCY") {
    return { mode: "ALL_IN_AGENCY" };
  }
  if (!Array.isArray(rawClientIds)) {
    return { mode: "RESTRICTED", clientIds: [] };
  }
  const normalized = rawClientIds
    .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    .map((id) => id.trim());
  return { mode: "RESTRICTED", clientIds: Array.from(new Set(normalized)) };
}

export function createMcpAuthContext(input: {
  grantId: string;
  agencyId: string;
  createdByUserId: string;
  clientScopeMode: string;
  allowedClientIds: unknown;
  allowedTools: unknown;
}): AuthContext {
  const allowedTools = Array.isArray(input.allowedTools)
    ? input.allowedTools.filter((t): t is string => typeof t === "string" && t.length > 0)
    : [];

  return {
    principalType: "MCP_GRANT",
    userId: input.createdByUserId,
    agencyId: input.agencyId,
    role: "MCP_CLIENT",
    isSuperAdmin: false,
    grantId: input.grantId,
    clientScope: parseClientScope(input.clientScopeMode, input.allowedClientIds),
    allowedTools,
  };
}

/**
 * Fail-closed check that `clientId` is permitted by `ctx.clientScope`.
 */
export function isClientIdAllowedByScope(ctx: AuthContext, clientId: string): boolean {
  if (ctx.isSuperAdmin && ctx.principalType === "USER") {
    return true;
  }
  if (ctx.clientScope.mode === "ALL_IN_AGENCY") {
    return true;
  }
  return ctx.clientScope.clientIds.includes(clientId);
}

/**
 * Verifies BOTH scope authorization AND database agency ownership of `clientId`.
 */
export async function assertClientInAuthScope(
  ctx: AuthContext,
  clientId: string
): Promise<{ id: string; agencyId: string; name: string }> {
  if (!isClientIdAllowedByScope(ctx, clientId)) {
    throw new Error("Client is outside authorized scope");
  }

  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { id: true, agencyId: true, name: true },
  });

  if (!client) {
    throw new Error("Client not found");
  }

  if (!ctx.isSuperAdmin && client.agencyId !== ctx.agencyId) {
    throw new Error("Client does not belong to authorized agency");
  }

  return client;
}

/**
 * Builds a Prisma `where` filter for `Client` queries restricted to `ctx`.
 */
export function buildScopedClientWhere(ctx: AuthContext): {
  agencyId: string;
  id?: { in: string[] };
} {
  if (ctx.clientScope.mode === "ALL_IN_AGENCY") {
    return { agencyId: ctx.agencyId };
  }
  return {
    agencyId: ctx.agencyId,
    id: { in: ctx.clientScope.clientIds },
  };
}
