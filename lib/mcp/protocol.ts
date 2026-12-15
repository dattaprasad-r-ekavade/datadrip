import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  type AuthContext,
  assertClientInAuthScope,
  buildScopedClientWhere,
} from "@/lib/auth/context";
import { AuditLogService } from "@/lib/services/audit";
import {
  buildMcpWwwAuthenticateHeader,
  getCanonicalServerOrigin,
} from "@/lib/mcp/server-auth";
import {
  McpToolError,
  executeMcpTool,
  getMcpToolDefinitions,
} from "@/lib/mcp/server-tools";

export const SUPPORTED_MCP_VERSIONS = ["2026-07-28", "2025-11-25"] as const;
export type McpProtocolVersion = (typeof SUPPORTED_MCP_VERSIONS)[number];

export const LATEST_MCP_VERSION: McpProtocolVersion = "2026-07-28";
export const LEGACY_MCP_VERSION: McpProtocolVersion = "2025-11-25";

const SERVER_INFO = {
  name: "superadverts-mcp",
  version: "1.0.0",
} as const;

const SERVER_CAPABILITIES = {
  tools: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
} as const;

const jsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const CLIENT_SUMMARY_URI_REGEX = /^superadverts:\/\/clients\/([^/]+)\/summary$/;

export function getAllowedMcpOrigins(): Set<string> {
  const allowed = new Set<string>();
  allowed.add(getCanonicalServerOrigin());

  if (process.env.AUTH_URL) {
    try {
      allowed.add(new URL(process.env.AUTH_URL).origin);
    } catch {
      // Ignore malformed env override
    }
  }

  const extra = process.env.MCP_ALLOWED_ORIGINS;
  if (extra) {
    for (const raw of extra.split(",")) {
      const trimmed = raw.trim();
      if (!trimmed || trimmed.toLowerCase() === "null") continue;
      try {
        allowed.add(new URL(trimmed).origin);
      } catch {
        // Ignore malformed entries
      }
    }
  }

  return allowed;
}

export function validateMcpOrigin(originHeader: string | null): {
  valid: boolean;
  origin?: string;
} {
  if (originHeader === null) {
    // Non-browser bearer clients may omit Origin
    return { valid: true };
  }

  const trimmed = originHeader.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") {
    return { valid: false };
  }

  const allowed = getAllowedMcpOrigins();
  if (!allowed.has(trimmed)) {
    return { valid: false };
  }

  return { valid: true, origin: trimmed };
}

export function prefersSseResponse(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;
  const parts = acceptHeader
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  let sseQ: number | null = null;
  let sseIndex = -1;
  let jsonQ: number | null = null;
  let jsonIndex = -1;

  parts.forEach((part, idx) => {
    const [mediaTypeRaw, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
    let q = 1.0;
    for (const p of params) {
      if (p.startsWith("q=")) {
        const parsed = Number(p.slice(2));
        if (!Number.isNaN(parsed)) q = parsed;
      }
    }
    if (mediaTypeRaw === "text/event-stream") {
      sseQ = q;
      sseIndex = idx;
    } else if (mediaTypeRaw === "application/json") {
      jsonQ = q;
      jsonIndex = idx;
    }
  });

  if (sseQ === null || sseQ <= 0) return false;
  if (jsonQ === null || jsonQ <= 0) return true;
  if (sseQ > jsonQ) return true;
  if (sseQ === jsonQ) return sseIndex < jsonIndex;
  return false;
}

function buildJsonRpcSuccess(id: string | number | null, result: unknown) {
  return {
    jsonrpc: "2.0" as const,
    id,
    result,
  };
}

function buildJsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
) {
  return {
    jsonrpc: "2.0" as const,
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function formatMcpResponse(
  payload: unknown,
  options: {
    status: number;
    useSse: boolean;
    extraHeaders?: Record<string, string>;
  }
): Response {
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    ...(options.extraHeaders ?? {}),
  };

  if (options.useSse) {
    const sseBody = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
    return new Response(sseBody, {
      status: options.status,
      headers: {
        ...headers,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
      },
    });
  }

  return NextResponse.json(payload, {
    status: options.status,
    headers,
  });
}

function isSupportedProtocolVersion(value: string): value is McpProtocolVersion {
  return (SUPPORTED_MCP_VERSIONS as readonly string[]).includes(value);
}

export async function dispatchMcpRequest(
  request: Request,
  authCtx: AuthContext,
  meta?: { ipAddress?: string | null }
): Promise<Response> {
  const useSse = prefersSseResponse(request.headers.get("accept"));

  // 1. Validate MCP-Protocol-Version header if present
  const versionHeader = request.headers.get("mcp-protocol-version");
  let negotiatedVersion: McpProtocolVersion = LATEST_MCP_VERSION;
  if (versionHeader !== null) {
    const trimmedVersion = versionHeader.trim();
    if (!isSupportedProtocolVersion(trimmedVersion)) {
      return formatMcpResponse(
        buildJsonRpcError(
          null,
          -32022,
          `Unsupported MCP-Protocol-Version: ${trimmedVersion}`,
          { supportedVersions: [...SUPPORTED_MCP_VERSIONS] }
        ),
        { status: 400, useSse }
      );
    }
    negotiatedVersion = trimmedVersion;
  }

  // 2. Parse JSON-RPC body
  let rawJson: unknown;
  try {
    rawJson = await request.json();
  } catch {
    return formatMcpResponse(
      buildJsonRpcError(null, -32700, "Parse error: invalid JSON body"),
      { status: 400, useSse }
    );
  }

  const parsedReq = jsonRpcRequestSchema.safeParse(rawJson);
  if (!parsedReq.success) {
    return formatMcpResponse(
      buildJsonRpcError(null, -32600, "Invalid JSON-RPC 2.0 request"),
      { status: 400, useSse }
    );
  }

  const { id, method, params } = parsedReq.data;
  const responseId = id === undefined ? null : id;

  // 2b. Validate _meta.protocolVersion consistency when supplied in MCP 2026-07-28
  const metaObj =
    params && typeof params._meta === "object" && params._meta !== null
      ? (params._meta as Record<string, unknown>)
      : null;
  if (metaObj && typeof metaObj.protocolVersion === "string") {
    const bodyVersion = metaObj.protocolVersion.trim();
    if (!isSupportedProtocolVersion(bodyVersion)) {
      return formatMcpResponse(
        buildJsonRpcError(
          responseId,
          -32022,
          `Unsupported _meta.protocolVersion: ${bodyVersion}`,
          { supportedVersions: [...SUPPORTED_MCP_VERSIONS] }
        ),
        { status: 400, useSse }
      );
    }
    if (versionHeader !== null && bodyVersion !== negotiatedVersion) {
      return formatMcpResponse(
        buildJsonRpcError(
          responseId,
          -32020,
          "MCP-Protocol-Version header does not match params._meta.protocolVersion"
        ),
        { status: 400, useSse }
      );
    }
    negotiatedVersion = bodyVersion;
  }

  // 3. Validate per-request metadata headers (MCP-Method, MCP-Name) against body
  const mcpMethodHeader = request.headers.get("mcp-method");
  if (mcpMethodHeader !== null && mcpMethodHeader.trim() !== method) {
    return formatMcpResponse(
      buildJsonRpcError(
        responseId,
        -32020,
        "MCP-Method header does not match JSON-RPC method"
      ),
      { status: 400, useSse }
    );
  }

  const mcpNameHeader = request.headers.get("mcp-name");
  if (mcpNameHeader !== null) {
    const bodyParamName =
      params && typeof params.name === "string" ? params.name : undefined;
    if (bodyParamName !== mcpNameHeader.trim()) {
      return formatMcpResponse(
        buildJsonRpcError(
          responseId,
          -32020,
          "MCP-Name header does not match JSON-RPC params.name"
        ),
        { status: 400, useSse }
      );
    }
  }

  // 4. Handle notification (no id -> HTTP 202 with empty body)
  if (method === "notifications/initialized") {
    if (id !== undefined) {
      return formatMcpResponse(
        buildJsonRpcError(
          responseId,
          -32600,
          "notifications/initialized must be a JSON-RPC notification without id"
        ),
        { status: 400, useSse }
      );
    }
    return new Response(null, {
      status: 202,
      headers: { "Cache-Control": "no-store" },
    });
  }

  // 5. Dispatch RPC methods
  switch (method) {
    case "server/discover": {
      return formatMcpResponse(
        buildJsonRpcSuccess(responseId, {
          protocolVersion: negotiatedVersion,
          serverInfo: SERVER_INFO,
          capabilities: SERVER_CAPABILITIES,
        }),
        { status: 200, useSse }
      );
    }

    case "initialize": {
      const requested =
        params && typeof params.protocolVersion === "string"
          ? params.protocolVersion
          : undefined;
      const version =
        requested && isSupportedProtocolVersion(requested)
          ? requested
          : versionHeader !== null
            ? negotiatedVersion
            : LEGACY_MCP_VERSION;

      return formatMcpResponse(
        buildJsonRpcSuccess(responseId, {
          protocolVersion: version,
          serverInfo: SERVER_INFO,
          capabilities: SERVER_CAPABILITIES,
        }),
        { status: 200, useSse }
      );
    }

    case "ping": {
      return formatMcpResponse(buildJsonRpcSuccess(responseId, {}), {
        status: 200,
        useSse,
      });
    }

    case "tools/list": {
      const tools = getMcpToolDefinitions(authCtx.allowedTools).map(
        ({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })
      );
      return formatMcpResponse(buildJsonRpcSuccess(responseId, { tools }), {
        status: 200,
        useSse,
      });
    }

    case "tools/call": {
      const toolName =
        params && typeof params.name === "string" ? params.name : "";
      if (!toolName) {
        return formatMcpResponse(
          buildJsonRpcError(responseId, -32602, "tools/call requires params.name"),
          { status: 400, useSse }
        );
      }

      if (!authCtx.allowedTools || !authCtx.allowedTools.includes(toolName)) {
        return formatMcpResponse(
          buildJsonRpcError(
            responseId,
            -32003,
            `Tool "${toolName}" is outside authorized token scope`
          ),
          {
            status: 403,
            useSse,
            extraHeaders: {
              "WWW-Authenticate": buildMcpWwwAuthenticateHeader({
                error: "insufficient_scope",
                errorDescription: `Tool ${toolName} not granted`,
              }),
            },
          }
        );
      }

      const rawArgs =
        params && params.arguments !== undefined ? params.arguments : {};
      try {
        const output = await executeMcpTool(authCtx, toolName, rawArgs, {
          ipAddress: meta?.ipAddress ?? null,
        });
        return formatMcpResponse(
          buildJsonRpcSuccess(responseId, {
            content: [{ type: "text", text: JSON.stringify(output) }],
            structuredContent: output,
            isError: false,
          }),
          { status: 200, useSse }
        );
      } catch (err) {
        if (err instanceof McpToolError) {
          return formatMcpResponse(
            buildJsonRpcError(responseId, err.jsonRpcCode, err.message, err.data),
            {
              status: err.httpStatus,
              useSse,
            }
          );
        }
        return formatMcpResponse(
          buildJsonRpcError(
            responseId,
            -32603,
            err instanceof Error ? err.message : "Tool execution failed"
          ),
          { status: 500, useSse }
        );
      }
    }

    case "resources/list": {
      if (!authCtx.allowedTools || !authCtx.allowedTools.includes("list_clients")) {
        return formatMcpResponse(
          buildJsonRpcError(
            responseId,
            -32003,
            "Resource listing requires list_clients permission"
          ),
          {
            status: 403,
            useSse,
            extraHeaders: {
              "WWW-Authenticate": buildMcpWwwAuthenticateHeader({
                error: "insufficient_scope",
                errorDescription: "list_clients scope required for resources/list",
              }),
            },
          }
        );
      }

      const clients = await prisma.client.findMany({
        where: buildScopedClientWhere(authCtx),
        select: { id: true, name: true },
        orderBy: { name: "asc" },
        take: 100,
      });

      const resources = clients.map((c) => ({
        uri: `superadverts://clients/${c.id}/summary`,
        name: c.name,
        description: `Tenant-scoped performance summary for ${c.name}`,
        mimeType: "application/json",
      }));

      return formatMcpResponse(buildJsonRpcSuccess(responseId, { resources }), {
        status: 200,
        useSse,
      });
    }

    case "resources/read": {
      if (!authCtx.allowedTools || !authCtx.allowedTools.includes("get_campaign_metrics")) {
        return formatMcpResponse(
          buildJsonRpcError(
            responseId,
            -32003,
            "Resource reading requires get_campaign_metrics permission"
          ),
          {
            status: 403,
            useSse,
            extraHeaders: {
              "WWW-Authenticate": buildMcpWwwAuthenticateHeader({
                error: "insufficient_scope",
                errorDescription: "get_campaign_metrics scope required for resources/read",
              }),
            },
          }
        );
      }
      const uri = params && typeof params.uri === "string" ? params.uri : "";
      const match = CLIENT_SUMMARY_URI_REGEX.exec(uri);
      if (!match) {
        return formatMcpResponse(
          buildJsonRpcError(
            responseId,
            -32602,
            "Invalid resource URI; expected superadverts://clients/{clientId}/summary"
          ),
          { status: 400, useSse }
        );
      }

      const clientId = match[1];
      let scopedClient: { id: string; agencyId: string; name: string };
      try {
        scopedClient = await assertClientInAuthScope(authCtx, clientId);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Client access denied";
        const status = message === "Client not found" ? 404 : 403;
        return formatMcpResponse(
          buildJsonRpcError(
            responseId,
            status === 404 ? -32004 : -32003,
            message
          ),
          { status, useSse }
        );
      }

      const since30d = new Date(Date.now() - 30 * 86_400_000);
      const [clientRow, metricAgg] = await Promise.all([
        prisma.client.findUnique({
          where: { id: scopedClient.id },
          select: {
            id: true,
            agencyId: true,
            name: true,
            autoSendReports: true,
            createdAt: true,
            updatedAt: true,
            metaAccount: {
              select: { accountId: true, lastSyncAt: true, lastSyncStatus: true },
            },
            googleAccount: {
              select: { customerId: true, lastSyncAt: true, lastSyncStatus: true },
            },
            _count: {
              select: { metrics: true, reports: true, insights: true },
            },
          },
        }),
        prisma.campaignMetric.aggregate({
          where: { clientId: scopedClient.id, date: { gte: since30d } },
          _sum: {
            spend: true,
            impressions: true,
            clicks: true,
            conversions: true,
          },
        }),
      ]);

      const summary = {
        client: clientRow,
        last30Days: {
          spend: Number(metricAgg._sum.spend ?? 0),
          impressions: Number(metricAgg._sum.impressions ?? 0),
          clicks: Number(metricAgg._sum.clicks ?? 0),
          conversions: Number(metricAgg._sum.conversions ?? 0),
        },
      };

      await AuditLogService.record({
        agencyId: authCtx.agencyId,
        userId: authCtx.userId,
        action: "mcp.resource.read",
        entityType: "Client",
        entityId: scopedClient.id,
        metadata: { uri, grantId: authCtx.grantId ?? null },
        ipAddress: meta?.ipAddress ?? null,
      });

      return formatMcpResponse(
        buildJsonRpcSuccess(responseId, {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(summary),
            },
          ],
        }),
        { status: 200, useSse }
      );
    }

    default: {
      return formatMcpResponse(
        buildJsonRpcError(responseId, -32601, `Method not found: ${method}`),
        { status: 404, useSse }
      );
    }
  }
}
