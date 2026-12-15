import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { canPerformAction } from "@/lib/auth/rbac";
import { sanitizeProviderDiagnostic } from "@/lib/integrations/errors";
import { classifyMcpTool } from "@/lib/mcp/client";
import { prisma } from "@/lib/prisma";
import { McpCredentialRepository } from "@/lib/security/mcp-credentials";
import { assertSafePublicUrl } from "@/lib/security/ssrf";
import { AuditLogService } from "@/lib/services/audit";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const createConnectionSchema = z.object({
  name: z.string().trim().min(1, "Connection name is required").max(120),
  serverUrl: z.string().trim().min(1, "Server URL is required"),
  transportType: z.enum(["STREAMABLE_HTTP"]).optional().default("STREAMABLE_HTTP"),
  authConfig: z
    .object({
      bearerToken: z.string().optional(),
      headers: z.record(z.string(), z.string()).optional(),
    })
    .nullable()
    .optional(),
  allowedTools: z.array(z.string().trim().min(1)).optional().default([]),
  agencyId: z.string().trim().min(1).optional(),
});

export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, agencyId: true, isSuperAdmin: true, role: true },
    });

    if (!user?.agencyId && !user?.isSuperAdmin) {
      return NextResponse.json(
        { error: "No agency found" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const requestedAgencyId = request.nextUrl.searchParams.get("agencyId");
    const targetAgencyId =
      user.isSuperAdmin && requestedAgencyId ? requestedAgencyId : user.agencyId;

    if (!targetAgencyId) {
      return NextResponse.json(
        { error: "Agency ID is required" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const rows = await prisma.mcpConnection.findMany({
      where: { agencyId: targetAgencyId },
      include: {
        bindings: {
          orderBy: { createdAt: "asc" },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const connections = rows.map((row) => ({
      ...McpCredentialRepository.toSafeDto(row),
      bindings: row.bindings,
    }));

    return NextResponse.json(
      { connections },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("Failed to list MCP connections:", error);
    return NextResponse.json(
      { error: "Failed to load MCP connections" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, agencyId: true, isSuperAdmin: true, role: true },
    });

    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsedBody = createConnectionSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          error:
            parsedBody.error.issues[0]?.message ?? "Invalid MCP connection payload",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const data = parsedBody.data;
    const targetAgencyId =
      user.isSuperAdmin && data.agencyId ? data.agencyId : user.agencyId;

    if (!targetAgencyId) {
      return NextResponse.json(
        { error: "Agency ID is required" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (!canPerformAction(user, "mcp:manage_connections", targetAgencyId)) {
      return NextResponse.json(
        { error: "Forbidden" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    let parsedUrl: URL;
    try {
      parsedUrl = assertSafePublicUrl(data.serverUrl);
      if (parsedUrl.protocol !== "https:") {
        return NextResponse.json(
          { error: "Outbound MCP connectors require HTTPS URLs" },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Invalid or unsafe server URL",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    let encryptedAuthConfig: string | null = null;
    try {
      encryptedAuthConfig = McpCredentialRepository.encryptForStorage(
        data.authConfig,
        parsedUrl.origin
      );
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Invalid auth configuration",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const safeAllowedTools = Array.from(new Set(data.allowedTools)).filter(
      (tool) => classifyMcpTool(tool) === "READ"
    );

    const created = await prisma.mcpConnection.create({
      data: {
        agencyId: targetAgencyId,
        name: data.name,
        serverUrl: parsedUrl.toString(),
        serverOrigin: parsedUrl.origin,
        transportType: data.transportType,
        encryptedAuthConfig,
        allowedTools: safeAllowedTools,
        toolClassifications: {},
        allowWriteTools: false,
        version: 1,
        status: "PENDING",
      },
      include: {
        bindings: true,
      },
    });

    await AuditLogService.record({
      agencyId: targetAgencyId,
      userId: user.id,
      action: "MCP_CONNECTION_CREATED",
      entityType: "McpConnection",
      entityId: created.id,
      metadata: {
        name: created.name,
        serverOrigin: created.serverOrigin,
        hasAuthConfigured: Boolean(encryptedAuthConfig),
      },
    });

    return NextResponse.json(
      {
        connection: {
          ...McpCredentialRepository.toSafeDto(created),
          bindings: created.bindings,
        },
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("Failed to create MCP connection:", error);
    return NextResponse.json(
      {
        error: sanitizeProviderDiagnostic(
          error instanceof Error ? error.message : "Failed to create connection"
        ),
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
