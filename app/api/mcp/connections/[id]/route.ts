import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { canPerformAction } from "@/lib/auth/rbac";
import { sanitizeProviderDiagnostic } from "@/lib/integrations/errors";
import { classifyMcpTool, McpClientRuntime } from "@/lib/mcp/client";
import { prisma } from "@/lib/prisma";
import { McpCredentialRepository } from "@/lib/security/mcp-credentials";
import { assertSafePublicUrl } from "@/lib/security/ssrf";
import { AuditLogService } from "@/lib/services/audit";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

interface RouteParams {
  params: Promise<{ id: string }>;
}

const patchConnectionSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  serverUrl: z.string().trim().min(1).optional(),
  allowedTools: z.array(z.string().trim().min(1)).optional(),
  authConfig: z
    .object({
      bearerToken: z.string().optional(),
      headers: z.record(z.string(), z.string()).optional(),
    })
    .nullable()
    .optional(),
});

const postActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("test_discover"),
  }),
  z.object({
    action: z.literal("bind_client"),
    clientId: z.string().trim().min(1, "clientId is required"),
    approvedResourceId: z.string().trim().max(240).nullable().optional(),
    enabledTools: z.array(z.string().trim().min(1)),
  }),
  z.object({
    action: z.literal("unbind_client"),
    clientId: z.string().trim().min(1, "clientId is required"),
  }),
]);

async function loadAuthorizedConnection(connectionId: string) {
  const session = await auth();
  if (!session?.user?.id) {
    return {
      errorResponse: NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS }
      ),
    };
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, agencyId: true, isSuperAdmin: true, role: true },
  });

  if (!user) {
    return {
      errorResponse: NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS }
      ),
    };
  }

  const existing = await prisma.mcpConnection.findUnique({
    where: { id: connectionId },
    include: { bindings: true },
  });

  if (!existing) {
    return {
      errorResponse: NextResponse.json(
        { error: "MCP connection not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      ),
    };
  }

  if (!canPerformAction(user, "mcp:manage_connections", existing.agencyId)) {
    return {
      errorResponse: NextResponse.json(
        { error: "Forbidden" },
        { status: 403, headers: NO_STORE_HEADERS }
      ),
    };
  }

  return { user, existing };
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const authResult = await loadAuthorizedConnection(id);
    if ("errorResponse" in authResult) {
      return authResult.errorResponse;
    }
    const { user, existing } = authResult;

    const rawBody = await request.json().catch(() => null);
    const parsedBody = patchConnectionSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          error:
            parsedBody.error.issues[0]?.message ?? "Invalid update payload",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const data = parsedBody.data;
    let nextServerUrl = existing.serverUrl;
    let nextServerOrigin = existing.serverOrigin;
    let originChanged = false;

    if (data.serverUrl !== undefined) {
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
              err instanceof Error
                ? err.message
                : "Invalid or unsafe server URL",
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      nextServerUrl = parsedUrl.toString();
      nextServerOrigin = parsedUrl.origin;
      originChanged = nextServerOrigin !== existing.serverOrigin;
    }

    let nextEncryptedAuthConfig = existing.encryptedAuthConfig;
    let nextAllowedTools = Array.isArray(existing.allowedTools)
      ? existing.allowedTools.filter((t): t is string => typeof t === "string")
      : [];
    let nextToolClassifications = existing.toolClassifications ?? {};
    let nextStatus = existing.status;
    let nextLastCheckedAt = existing.lastCheckedAt;
    let nextLastError = existing.lastError;
    let nextVersion = existing.version;

    // C2: Origin change invalidates existing stored credentials (unless fresh authConfig is provided),
    // clears allowedTools, resets status to PENDING, and increments version.
    if (originChanged) {
      if (data.authConfig !== undefined && data.authConfig !== null) {
        try {
          nextEncryptedAuthConfig = McpCredentialRepository.encryptForStorage(
            data.authConfig,
            nextServerOrigin
          );
        } catch (err) {
          return NextResponse.json(
            {
              error:
                err instanceof Error
                  ? err.message
                  : "Invalid auth configuration",
            },
            { status: 400, headers: NO_STORE_HEADERS }
          );
        }
      } else {
        nextEncryptedAuthConfig = null;
      }
      nextAllowedTools = [];
      nextToolClassifications = {};
      nextStatus = "PENDING";
      nextLastCheckedAt = null;
      nextLastError = null;
      nextVersion = existing.version + 1;
    } else {
      if (data.authConfig !== undefined) {
        try {
          nextEncryptedAuthConfig =
            data.authConfig === null
              ? null
              : McpCredentialRepository.encryptForStorage(data.authConfig, nextServerOrigin);
          nextVersion = existing.version + 1;
        } catch (err) {
          return NextResponse.json(
            {
              error:
                err instanceof Error
                  ? err.message
                  : "Invalid auth configuration",
            },
            { status: 400, headers: NO_STORE_HEADERS }
          );
        }
      }

      if (data.allowedTools !== undefined) {
        const classifications =
          existing.toolClassifications &&
          typeof existing.toolClassifications === "object"
            ? (existing.toolClassifications as Record<string, unknown>)
            : {};

        const requestedTools = Array.from(new Set(data.allowedTools));
        for (const tool of requestedTools) {
          if (
            classifications[tool] === "WRITE" ||
            classifyMcpTool(tool) === "WRITE"
          ) {
            return NextResponse.json(
              {
                error: `Tool "${tool}" is classified as WRITE and cannot be enabled for automated workflows`,
              },
              { status: 400, headers: NO_STORE_HEADERS }
            );
          }
        }
        nextAllowedTools = requestedTools;
      }
    }

    // H1: Optimistic version check prevents lost updates / origin-credential race conditions
    const versionedUpdate = await prisma.mcpConnection.updateMany({
      where: {
        id: existing.id,
        agencyId: existing.agencyId,
        version: existing.version,
      },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        serverUrl: nextServerUrl,
        serverOrigin: nextServerOrigin,
        encryptedAuthConfig: nextEncryptedAuthConfig,
        allowedTools: nextAllowedTools,
        toolClassifications: nextToolClassifications as object,
        allowWriteTools: false,
        status: nextStatus,
        lastCheckedAt: nextLastCheckedAt,
        lastError: nextLastError,
        version: nextVersion,
      },
    });

    if (versionedUpdate.count === 0) {
      return NextResponse.json(
        { error: "Connection was concurrently modified; please retry" },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const updated = await prisma.mcpConnection.findUnique({
      where: { id: existing.id },
      include: { bindings: true },
    });
    if (!updated) {
      return NextResponse.json(
        { error: "Connection not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    await AuditLogService.record({
      agencyId: existing.agencyId,
      userId: user.id,
      action: "MCP_CONNECTION_UPDATED",
      entityType: "McpConnection",
      entityId: existing.id,
      metadata: {
        originChanged,
        version: updated.version,
        allowedToolsCount: nextAllowedTools.length,
      },
    });

    return NextResponse.json(
      {
        connection: {
          ...McpCredentialRepository.toSafeDto(updated),
          bindings: updated.bindings,
        },
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("Failed to update MCP connection:", error);
    return NextResponse.json(
      {
        error: sanitizeProviderDiagnostic(
          error instanceof Error ? error.message : "Failed to update connection"
        ),
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const authResult = await loadAuthorizedConnection(id);
    if ("errorResponse" in authResult) {
      return authResult.errorResponse;
    }
    const { user, existing } = authResult;

    await prisma.mcpConnection.delete({
      where: { id: existing.id },
    });

    await AuditLogService.record({
      agencyId: existing.agencyId,
      userId: user.id,
      action: "MCP_CONNECTION_DELETED",
      entityType: "McpConnection",
      entityId: existing.id,
      metadata: {
        name: existing.name,
        serverOrigin: existing.serverOrigin,
      },
    });

    return NextResponse.json(
      { deleted: true },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("Failed to delete MCP connection:", error);
    return NextResponse.json(
      { error: "Failed to delete MCP connection" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const authResult = await loadAuthorizedConnection(id);
    if ("errorResponse" in authResult) {
      return authResult.errorResponse;
    }
    const { user, existing } = authResult;

    const rawBody = await request.json().catch(() => null);
    const parsedAction = postActionSchema.safeParse(rawBody);
    if (!parsedAction.success) {
      return NextResponse.json(
        {
          error:
            parsedAction.error.issues[0]?.message ?? "Invalid MCP action payload",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const payload = parsedAction.data;

    if (payload.action === "test_discover") {
      try {
        const result = await McpClientRuntime.discoverTools(
          existing.id,
          existing.agencyId,
          { persist: true }
        );

        const refreshed = await prisma.mcpConnection.findUniqueOrThrow({
          where: { id: existing.id },
          include: { bindings: true },
        });

        await AuditLogService.record({
          agencyId: existing.agencyId,
          userId: user.id,
          action: "MCP_CONNECTION_DISCOVERED",
          entityType: "McpConnection",
          entityId: existing.id,
          metadata: {
            protocolVersion: result.protocolVersion,
            toolCount: result.tools.length,
          },
        });

        return NextResponse.json(
          {
            ok: true,
            protocolVersion: result.protocolVersion,
            discoveredTools: result.tools,
            connection: {
              ...McpCredentialRepository.toSafeDto(refreshed),
              bindings: refreshed.bindings,
            },
          },
          { status: 200, headers: NO_STORE_HEADERS }
        );
      } catch (err) {
        const sanitizedError = sanitizeProviderDiagnostic(
          err instanceof Error ? err.message : "Tool discovery failed"
        );

        const refreshed = await prisma.mcpConnection.findUnique({
          where: { id: existing.id },
          include: { bindings: true },
        });

        await AuditLogService.record({
          agencyId: existing.agencyId,
          userId: user.id,
          action: "MCP_CONNECTION_DISCOVER_FAILED",
          entityType: "McpConnection",
          entityId: existing.id,
          metadata: { error: sanitizedError },
        });

        return NextResponse.json(
          {
            ok: false,
            error: sanitizedError,
            connection: refreshed
              ? {
                  ...McpCredentialRepository.toSafeDto(refreshed),
                  bindings: refreshed.bindings,
                }
              : null,
          },
          { status: 502, headers: NO_STORE_HEADERS }
        );
      }
    }

    if (payload.action === "bind_client") {
      const client = await prisma.client.findFirst({
        where: { id: payload.clientId, agencyId: existing.agencyId },
        select: { id: true, name: true },
      });

      if (!client) {
        return NextResponse.json(
          { error: "Client not found in agency" },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const connectionAllowedTools = Array.isArray(existing.allowedTools)
        ? existing.allowedTools.filter((t): t is string => typeof t === "string")
        : [];
      const classifications =
        existing.toolClassifications &&
        typeof existing.toolClassifications === "object"
          ? (existing.toolClassifications as Record<string, unknown>)
          : {};

      const uniqueTools = Array.from(new Set(payload.enabledTools));
      for (const tool of uniqueTools) {
        if (!connectionAllowedTools.includes(tool)) {
          return NextResponse.json(
            {
              error: `Tool "${tool}" must be enabled in the connection allowlist first`,
            },
            { status: 400, headers: NO_STORE_HEADERS }
          );
        }
        if (
          classifications[tool] === "WRITE" ||
          classifyMcpTool(tool) === "WRITE"
        ) {
          return NextResponse.json(
            {
              error: `Tool "${tool}" is classified as WRITE and cannot be bound`,
            },
            { status: 400, headers: NO_STORE_HEADERS }
          );
        }
      }

      const binding = await prisma.mcpClientBinding.upsert({
        where: {
          connectionId_clientId: {
            connectionId: existing.id,
            clientId: client.id,
          },
        },
        create: {
          agencyId: existing.agencyId,
          connectionId: existing.id,
          clientId: client.id,
          approvedResourceId: payload.approvedResourceId ?? null,
          enabledTools: uniqueTools,
        },
        update: {
          approvedResourceId: payload.approvedResourceId ?? null,
          enabledTools: uniqueTools,
        },
      });

      await AuditLogService.record({
        agencyId: existing.agencyId,
        userId: user.id,
        action: "MCP_CLIENT_BOUND",
        entityType: "McpClientBinding",
        entityId: binding.id,
        metadata: {
          connectionId: existing.id,
          clientId: client.id,
          enabledTools: uniqueTools,
        },
      });

      return NextResponse.json(
        { binding },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    // unbind_client
    const deleted = await prisma.mcpClientBinding.deleteMany({
      where: {
        connectionId: existing.id,
        clientId: payload.clientId,
        agencyId: existing.agencyId,
      },
    });

    await AuditLogService.record({
      agencyId: existing.agencyId,
      userId: user.id,
      action: "MCP_CLIENT_UNBOUND",
      entityType: "McpConnection",
      entityId: existing.id,
      metadata: {
        clientId: payload.clientId,
        removedCount: deleted.count,
      },
    });

    return NextResponse.json(
      { unbound: true, removedCount: deleted.count },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("MCP connection action failed:", error);
    return NextResponse.json(
      {
        error: sanitizeProviderDiagnostic(
          error instanceof Error ? error.message : "MCP connection action failed"
        ),
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
