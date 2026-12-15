import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { AuditLogService } from "@/lib/services/audit";
import {
  createMcpApiToken,
  listMcpApiTokens,
  revokeMcpApiToken,
} from "@/lib/mcp/server-auth";
import { ALL_MCP_TOOL_NAMES } from "@/lib/mcp/server-tools";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(100),
  clientScopeMode: z.enum(["ALL_IN_AGENCY", "RESTRICTED"]).default("RESTRICTED"),
  allowedClientIds: z.array(z.string().min(1)).optional().default([]),
  allowedTools: z
    .array(z.string().min(1))
    .min(1)
    .refine(
      (tools) => tools.every((t) => ALL_MCP_TOOL_NAMES.includes(t)),
      "One or more tools are invalid"
    ),
  expiresInDays: z.number().int().min(1).max(365).optional().default(30),
  agencyId: z.string().min(1).optional(),
});

async function getAuthenticatedUser() {
  const session = await auth();
  if (!session?.user?.id) {
    return null;
  }
  return prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, agencyId: true, role: true, isSuperAdmin: true },
  });
}

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const { searchParams } = new URL(request.url);
  const requestedAgencyId = searchParams.get("agencyId") || undefined;
  const targetAgencyId =
    user.isSuperAdmin && requestedAgencyId ? requestedAgencyId : user.agencyId;

  if (!targetAgencyId || !canPerformAction(user, "mcp:manage_tokens", targetAgencyId)) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const tokens = await listMcpApiTokens(targetAgencyId);
  return NextResponse.json({ tokens }, { status: 200, headers: NO_STORE_HEADERS });
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let body: z.infer<typeof createTokenSchema>;
  try {
    body = createTokenSchema.parse(await request.json());
  } catch (err) {
    return NextResponse.json(
      {
        error: "Invalid token creation request",
        details: err instanceof z.ZodError ? err.flatten() : undefined,
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const targetAgencyId =
    user.isSuperAdmin && body.agencyId ? body.agencyId : user.agencyId;
  if (!targetAgencyId || !canPerformAction(user, "mcp:manage_tokens", targetAgencyId)) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const created = await createMcpApiToken({
      agencyId: targetAgencyId,
      createdByUserId: user.id,
      name: body.name,
      clientScopeMode: body.clientScopeMode,
      allowedClientIds: body.allowedClientIds,
      allowedTools: body.allowedTools,
      expiresInDays: body.expiresInDays,
    });

    await AuditLogService.record({
      agencyId: targetAgencyId,
      userId: user.id,
      action: "mcp.token.created",
      entityType: "McpApiToken",
      entityId: created.record.id,
      metadata: {
        tokenPrefix: created.record.tokenPrefix,
        clientScopeMode: created.record.clientScopeMode,
        allowedTools: created.record.allowedTools,
      },
    });

    return NextResponse.json(created, { status: 201, headers: NO_STORE_HEADERS });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create MCP token" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json(
      { error: "Token id query parameter is required" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const requestedAgencyId = searchParams.get("agencyId") || undefined;
  const targetAgencyId =
    user.isSuperAdmin && requestedAgencyId ? requestedAgencyId : user.agencyId;

  if (!targetAgencyId || !canPerformAction(user, "mcp:manage_tokens", targetAgencyId)) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const revoked = await revokeMcpApiToken(targetAgencyId, id);
  if (!revoked) {
    return NextResponse.json(
      { error: "MCP token not found" },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  await AuditLogService.record({
    agencyId: targetAgencyId,
    userId: user.id,
    action: "mcp.token.revoked",
    entityType: "McpApiToken",
    entityId: id,
  });

  return NextResponse.json(
    { revoked: true, id: revoked.id, revokedAt: revoked.revokedAt },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
