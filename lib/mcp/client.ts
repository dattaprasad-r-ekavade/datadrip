import { prisma } from "@/lib/prisma";
import { sanitizeProviderDiagnostic } from "@/lib/integrations/errors";
import {
  McpCredentialRepository,
  type McpAuthConfig,
} from "@/lib/security/mcp-credentials";
import {
  executePinnedOutboundRequest,
  type OutboundRequestOptions,
  type OutboundResponse,
} from "@/lib/security/outbound-http";
import { AuditLogService } from "@/lib/services/audit";
import { UsageService } from "@/lib/services/usage";

export const MCP_PROTOCOL_2026 = "2026-07-28";
export const MCP_PROTOCOL_2025 = "2025-11-25";
export const MAX_SSE_EVENTS = 200;

export type McpToolClassification = "READ" | "WRITE";

export type McpTransportOptions = Omit<
  OutboundRequestOptions,
  "method" | "headers" | "body"
>;

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface DiscoveredMcpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
  classification: McpToolClassification;
}

export interface DiscoverToolsResult {
  protocolVersion: string;
  tools: DiscoveredMcpTool[];
  toolClassifications: Record<string, McpToolClassification>;
  serverInfo?: Record<string, unknown>;
}

export interface McpToolProvenance {
  connectionId: string;
  connectionName: string;
  serverOrigin: string;
  toolName: string;
  retrievedAt: string;
  resolvedIp: string;
  durationMs: number;
}

export interface McpToolCallResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
  isError: boolean;
  rawResult: Record<string, unknown>;
  provenance: McpToolProvenance;
}

export type SafeMcpToolCallResult =
  | {
      ok: true;
      data: McpToolCallResult;
      provenance: McpToolProvenance;
    }
  | {
      ok: false;
      error: string;
      degraded: true;
    };

export interface McpWorkflowBudgetConfig {
  maxToolCalls?: number;
  maxHttpRequests?: number;
  maxBytesPerResponse?: number;
  maxCumulativeBytes?: number;
  maxTotalDurationMs?: number;
  perRequestTimeoutMs?: number;
}

export class McpWorkflowBudget {
  readonly maxToolCalls: number;
  readonly maxHttpRequests: number;
  readonly maxBytesPerResponse: number;
  readonly maxCumulativeBytes: number;
  readonly maxTotalDurationMs: number;
  readonly perRequestTimeoutMs: number;
  readonly startedAt: number;

  private toolCallsUsed = 0;
  private httpRequestsUsed = 0;
  private cumulativeBytes = 0;

  constructor(config?: McpWorkflowBudgetConfig) {
    this.maxToolCalls = config?.maxToolCalls ?? 3;
    this.maxHttpRequests = config?.maxHttpRequests ?? 6;
    this.maxBytesPerResponse = config?.maxBytesPerResponse ?? 250_000;
    this.maxCumulativeBytes = config?.maxCumulativeBytes ?? 1_000_000;
    this.maxTotalDurationMs = config?.maxTotalDurationMs ?? 15_000;
    this.perRequestTimeoutMs = config?.perRequestTimeoutMs ?? 8_000;
    this.startedAt = Date.now();
  }

  getRemainingDurationMs(): number {
    return Math.max(0, this.maxTotalDurationMs - (Date.now() - this.startedAt));
  }

  reserveToolCall(): void {
    if (this.toolCallsUsed >= this.maxToolCalls) {
      throw new Error(
        `MCP workflow tool call budget exhausted (max ${this.maxToolCalls} tool calls)`
      );
    }
    if (this.getRemainingDurationMs() <= 0) {
      throw new Error(
        `MCP workflow duration budget exhausted (max ${this.maxTotalDurationMs}ms)`
      );
    }
    this.toolCallsUsed += 1;
  }

  reserveHttpRequest(overrideTimeoutMs?: number, overrideMaxBytes?: number): {
    timeoutMs: number;
    maxBytes: number;
  } {
    if (this.httpRequestsUsed >= this.maxHttpRequests) {
      throw new Error(
        `MCP workflow HTTP request budget exhausted (max ${this.maxHttpRequests} requests)`
      );
    }
    const remainingDuration = this.getRemainingDurationMs();
    if (remainingDuration <= 0) {
      throw new Error(
        `MCP workflow duration budget exhausted (max ${this.maxTotalDurationMs}ms)`
      );
    }
    const remainingBytes = this.maxCumulativeBytes - this.cumulativeBytes;
    if (remainingBytes <= 0) {
      throw new Error(
        `MCP workflow cumulative byte budget exhausted (max ${this.maxCumulativeBytes} bytes)`
      );
    }

    this.httpRequestsUsed += 1;

    const timeoutMs = Math.min(
      overrideTimeoutMs ?? this.perRequestTimeoutMs,
      remainingDuration
    );
    const maxBytes = Math.min(
      overrideMaxBytes ?? this.maxBytesPerResponse,
      remainingBytes
    );

    return { timeoutMs, maxBytes };
  }

  recordHttpResponseBytes(byteLength: number): void {
    this.cumulativeBytes += byteLength;
    if (this.cumulativeBytes > this.maxCumulativeBytes) {
      throw new Error(
        `MCP workflow cumulative byte budget exceeded (${this.cumulativeBytes} > ${this.maxCumulativeBytes} bytes)`
      );
    }
  }

  getSnapshot() {
    return {
      toolCallsUsed: this.toolCallsUsed,
      maxToolCalls: this.maxToolCalls,
      httpRequestsUsed: this.httpRequestsUsed,
      maxHttpRequests: this.maxHttpRequests,
      cumulativeBytes: this.cumulativeBytes,
      maxCumulativeBytes: this.maxCumulativeBytes,
      elapsedMs: Date.now() - this.startedAt,
      maxTotalDurationMs: this.maxTotalDurationMs,
    };
  }
}

const MUTATING_VERBS = new Set([
  "create",
  "update",
  "delete",
  "publish",
  "spend",
  "send",
  "post",
  "write",
  "set",
  "edit",
  "remove",
  "mutate",
  "patch",
  "put",
  "upsert",
  "approve",
  "revoke",
  "pause",
  "enable",
  "disable",
  "launch",
  "cancel",
  "charge",
  "refund",
  "transfer",
  "sync",
  "trigger",
  "execute",
  "run",
  "modify",
  "drop",
  "destroy",
  "insert",
  "import",
  "reset",
  "clear",
  "purge",
  "archive",
  "assign",
  "submit",
]);

const READ_VERBS = new Set([
  "get",
  "list",
  "read",
  "fetch",
  "search",
  "query",
  "find",
  "lookup",
  "inspect",
  "describe",
  "check",
  "count",
  "view",
  "show",
  "metrics",
  "analytics",
  "summary",
  "report",
  "discover",
  "ping",
  "health",
  "export",
  "stats",
  "status",
  "preview",
  "resolve",
  "analyze",
]);

function tokenizeToolName(toolName: string): string[] {
  return toolName
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Classifies an MCP tool conservatively server-side.
 * Never trusts remote `readOnlyHint: true` to mark a mutating-named tool as READ.
 */
export function classifyMcpTool(
  toolName: string,
  annotations?: McpToolAnnotations | null
): McpToolClassification {
  const tokens = tokenizeToolName(toolName);
  if (tokens.some((token) => MUTATING_VERBS.has(token))) {
    return "WRITE";
  }

  if (annotations?.destructiveHint === true || annotations?.readOnlyHint === false) {
    return "WRITE";
  }

  if (tokens.some((token) => READ_VERBS.has(token))) {
    return "READ";
  }

  if (annotations?.readOnlyHint === true) {
    return "READ";
  }

  return "WRITE";
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

class McpHttpError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "McpHttpError";
    this.status = status;
  }
}

class McpJsonRpcError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.name = "McpJsonRpcError";
    this.code = code;
  }
}

function matchJsonRpcPayload(
  parsed: unknown,
  expectedId: string | number
): JsonRpcResponse | null {
  const isValidEnvelope = (item: unknown): item is JsonRpcResponse =>
    typeof item === "object" &&
    item !== null &&
    (item as JsonRpcResponse).jsonrpc === "2.0" &&
    ("result" in item || "error" in item) &&
    (item as JsonRpcResponse).id === expectedId;

  if (Array.isArray(parsed)) {
    return parsed.find(isValidEnvelope) ?? null;
  }

  return isValidEnvelope(parsed) ? parsed : null;
}

export function parseSseJsonRpcResponse(
  body: string,
  expectedId: string | number
): JsonRpcResponse {
  const normalized = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawBlocks = normalized.split(/\n\n+/);

  let eventCount = 0;

  for (const block of rawBlocks) {
    const trimmedBlock = block.trim();
    if (!trimmedBlock) continue;

    const dataLines: string[] = [];
    for (const line of trimmedBlock.split("\n")) {
      if (line.startsWith(":")) continue; // SSE comment / keep-alive
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) continue;

    eventCount += 1;
    if (eventCount > MAX_SSE_EVENTS) {
      throw new Error(
        `SSE stream exceeded maximum event cap of ${MAX_SSE_EVENTS}`
      );
    }

    const payloadText = dataLines.join("\n").trim();
    if (!payloadText || payloadText === "[DONE]") continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadText);
    } catch {
      continue;
    }

    const candidate = matchJsonRpcPayload(parsed, expectedId);
    if (candidate) {
      return candidate;
    }
  }

  throw new Error(
    `SSE response did not contain a JSON-RPC 2.0 message matching id "${String(expectedId)}"`
  );
}

function parseMcpResponseBody(
  res: OutboundResponse,
  expectedId: string | number
): JsonRpcResponse {
  const contentType = (res.headers["content-type"] ?? "").toLowerCase();

  if (res.status < 200 || res.status >= 300) {
    throw new McpHttpError(
      `MCP server returned HTTP ${res.status}`,
      res.status
    );
  }

  if (contentType.includes("text/event-stream")) {
    return parseSseJsonRpcResponse(res.body, expectedId);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new Error("MCP server returned non-JSON response payload");
  }

  const matched = matchJsonRpcPayload(parsed, expectedId);
  if (!matched) {
    throw new Error("MCP server returned an unrecognized JSON-RPC payload");
  }
  return matched;
}

function buildAuthHeaders(authConfig: McpAuthConfig | null): Record<string, string> {
  if (!authConfig) return {};
  const headers: Record<string, string> = {};
  if (authConfig.headers) {
    for (const [k, v] of Object.entries(authConfig.headers)) {
      headers[k] = v;
    }
  }
  if (authConfig.bearerToken) {
    headers["Authorization"] = `Bearer ${authConfig.bearerToken}`;
  }
  return headers;
}

async function sendJsonRpcRequest(input: {
  serverUrl: string;
  method: string;
  params?: Record<string, unknown>;
  protocolVersion: string;
  sessionId?: string;
  authConfig: McpAuthConfig | null;
  budget: McpWorkflowBudget;
  transportOptions?: McpTransportOptions;
}): Promise<{ response: JsonRpcResponse; rawResponse: OutboundResponse }> {
  const requestId = `${input.method}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { timeoutMs, maxBytes } = input.budget.reserveHttpRequest(
    input.transportOptions?.timeoutMs,
    input.transportOptions?.maxBytes
  );

  const authHeaders = buildAuthHeaders(input.authConfig);
  const headers: Record<string, string> = {
    ...authHeaders,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": input.protocolVersion,
  };
  if (input.protocolVersion === MCP_PROTOCOL_2026) {
    headers["MCP-Method"] = input.method;
    if (input.params && typeof input.params.name === "string") {
      headers["MCP-Name"] = input.params.name;
    }
  }
  if (input.sessionId) {
    headers["Mcp-Session-Id"] = input.sessionId;
  }

  const paramsPayload: Record<string, unknown> = { ...(input.params ?? {}) };
  if (input.protocolVersion === MCP_PROTOCOL_2026) {
    paramsPayload._meta = {
      ...(typeof paramsPayload._meta === "object" && paramsPayload._meta !== null
        ? (paramsPayload._meta as Record<string, unknown>)
        : {}),
      protocolVersion: input.protocolVersion,
    };
  }

  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: requestId,
    method: input.method,
    params: paramsPayload,
  });

  const rawResponse = await executePinnedOutboundRequest(input.serverUrl, {
    ...input.transportOptions,
    method: "POST",
    headers,
    body,
    timeoutMs,
    maxBytes,
  });

  input.budget.recordHttpResponseBytes(Buffer.byteLength(rawResponse.body, "utf8"));

  const rpcResponse = parseMcpResponseBody(rawResponse, requestId);
  if (rpcResponse.error) {
    throw new McpJsonRpcError(
      rpcResponse.error.message || `JSON-RPC error (${rpcResponse.error.code ?? -32000})`,
      rpcResponse.error.code ?? -32000
    );
  }

  return { response: rpcResponse, rawResponse };
}

function shouldFallbackTo2025(error: unknown): boolean {
  if (error instanceof McpJsonRpcError) {
    // -32601 Method not found, -32602 Invalid params, -32600 Invalid request
    return error.code === -32601 || error.code === -32602 || error.code === -32600;
  }
  if (error instanceof McpHttpError) {
    // 400/404/405/415/501 indicate unsupported endpoint/version; never fallback on 401/403
    return [400, 404, 405, 415, 501].includes(error.status);
  }
  return false;
}

function normalizeDiscoveredTools(rawTools: unknown): {
  tools: DiscoveredMcpTool[];
  toolClassifications: Record<string, McpToolClassification>;
} {
  const list = Array.isArray(rawTools) ? rawTools : [];
  const tools: DiscoveredMcpTool[] = [];
  const toolClassifications: Record<string, McpToolClassification> = {};

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!name) continue;

    const annotations =
      record.annotations && typeof record.annotations === "object"
        ? (record.annotations as McpToolAnnotations)
        : undefined;
    const classification = classifyMcpTool(name, annotations);

    toolClassifications[name] = classification;
    tools.push({
      name,
      description:
        typeof record.description === "string" ? record.description : undefined,
      inputSchema:
        record.inputSchema && typeof record.inputSchema === "object"
          ? (record.inputSchema as Record<string, unknown>)
          : undefined,
      annotations,
      classification,
    });
  }

  return { tools, toolClassifications };
}

export class McpClientRuntime {
  /**
   * Discovers tools on an agency's configured outbound Streamable HTTP MCP server.
   * Tries MCP 2026-07-28 (`server/discover` + `tools/list`) and falls back cleanly
   * to MCP 2025-11-25 (`initialize` + `tools/list`).
   */
  static async discoverTools(
    connectionId: string,
    agencyId: string,
    options?: {
      budget?: McpWorkflowBudget;
      transportOptions?: McpTransportOptions;
      persist?: boolean;
    }
  ): Promise<DiscoverToolsResult> {
    // H1: Single consistent snapshot containing serverUrl, serverOrigin, version, and encryptedAuthConfig
    const connection = await prisma.mcpConnection.findFirst({
      where: { id: connectionId, agencyId },
    });
    if (!connection) {
      throw new Error("MCP connection not found for agency");
    }

    const authConfig = McpCredentialRepository.decryptStoredAuthConfig(
      connection.encryptedAuthConfig,
      connection.serverOrigin
    );
    const budget =
      options?.budget ??
      new McpWorkflowBudget({
        maxToolCalls: 0,
        maxHttpRequests: 10,
        maxTotalDurationMs: 15_000,
        perRequestTimeoutMs: 8_000,
      });

    const persist = options?.persist !== false;

    try {
      let protocolVersion = MCP_PROTOCOL_2026;
      let sessionId: string | undefined;
      let serverInfo: Record<string, unknown> | undefined;
      let collectedRawTools: unknown[] = [];
      let needsToolsList = true;

      try {
        const discoverRes = await sendJsonRpcRequest({
          serverUrl: connection.serverUrl,
          method: "server/discover",
          params: {
            protocolVersion: MCP_PROTOCOL_2026,
            capabilities: {},
            clientInfo: { name: "superadverts-mcp-client", version: "1.0.0" },
          },
          protocolVersion: MCP_PROTOCOL_2026,
          authConfig,
          budget,
          transportOptions: options?.transportOptions,
        });

        sessionId = discoverRes.rawResponse.headers["mcp-session-id"];
        const resObj = discoverRes.response.result ?? {};
        if (resObj.serverInfo && typeof resObj.serverInfo === "object") {
          serverInfo = resObj.serverInfo as Record<string, unknown>;
        }
        if (typeof resObj.protocolVersion === "string") {
          protocolVersion = resObj.protocolVersion;
        }
        if (Array.isArray(resObj.tools)) {
          collectedRawTools = resObj.tools;
          needsToolsList = Boolean(resObj.nextCursor);
        }
      } catch (err) {
        if (!shouldFallbackTo2025(err)) {
          throw err;
        }

        protocolVersion = MCP_PROTOCOL_2025;
        const initRes = await sendJsonRpcRequest({
          serverUrl: connection.serverUrl,
          method: "initialize",
          params: {
            protocolVersion: MCP_PROTOCOL_2025,
            capabilities: {},
            clientInfo: { name: "superadverts-mcp-client", version: "1.0.0" },
          },
          protocolVersion: MCP_PROTOCOL_2025,
          authConfig,
          budget,
          transportOptions: options?.transportOptions,
        });

        sessionId = initRes.rawResponse.headers["mcp-session-id"];
        const initObj = initRes.response.result ?? {};
        if (initObj.serverInfo && typeof initObj.serverInfo === "object") {
          serverInfo = initObj.serverInfo as Record<string, unknown>;
        }
        if (typeof initObj.protocolVersion === "string") {
          protocolVersion = initObj.protocolVersion;
        }
        // Complete MCP 2025-11-25 legacy handshake with notifications/initialized
        try {
          const { timeoutMs, maxBytes } = budget.reserveHttpRequest(
            options?.transportOptions?.timeoutMs,
            options?.transportOptions?.maxBytes
          );
          await executePinnedOutboundRequest(connection.serverUrl, {
            ...options?.transportOptions,
            method: "POST",
            headers: {
              ...buildAuthHeaders(authConfig),
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
              "MCP-Protocol-Version": protocolVersion,
              ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              method: "notifications/initialized",
              params: {},
            }),
            timeoutMs,
            maxBytes,
          });
        } catch {
          // Best-effort notification for legacy servers that don't require it
        }
        needsToolsList = true;
      }

      if (needsToolsList) {
        let cursor: string | undefined;
        let pages = 0;
        do {
          pages += 1;
          const listRes = await sendJsonRpcRequest({
            serverUrl: connection.serverUrl,
            method: "tools/list",
            params: cursor ? { cursor } : {},
            protocolVersion,
            sessionId,
            authConfig,
            budget,
            transportOptions: options?.transportOptions,
          });
          const listObj = listRes.response.result ?? {};
          if (Array.isArray(listObj.tools)) {
            collectedRawTools.push(...listObj.tools);
          }
          cursor =
            typeof listObj.nextCursor === "string" && listObj.nextCursor.length > 0
              ? listObj.nextCursor
              : undefined;
        } while (cursor && pages < 5);
      }

      const { tools, toolClassifications } = normalizeDiscoveredTools(collectedRawTools);

      if (persist) {
        // H1: Optimistic version check ensures stale discovery cannot overwrite concurrent origin rotation
        await prisma.mcpConnection.updateMany({
          where: { id: connection.id, agencyId, version: connection.version },
          data: {
            status: "ACTIVE",
            toolClassifications: toolClassifications as object,
            lastCheckedAt: new Date(),
            lastError: null,
          },
        });
      }

      return {
        protocolVersion,
        tools,
        toolClassifications,
        serverInfo,
      };
    } catch (error) {
      const sanitizedError = sanitizeProviderDiagnostic(
        error instanceof Error ? error.message : String(error)
      );
      if (persist) {
        await prisma.mcpConnection.updateMany({
          where: { id: connection.id, agencyId, version: connection.version },
          data: {
            status: "ERROR",
            lastCheckedAt: new Date(),
            lastError: sanitizedError,
          },
        });
      }
      throw new Error(sanitizedError);
    }
  }

  /**
   * Executes a read-only tool on an external MCP connector scoped to (agencyId, clientId).
   * Enforces client binding, allowlists, hard pilot write block, workflow budgets,
   * decrypted credential injection, and usage/audit logging.
   */
  static async callReadOnlyTool(input: {
    connectionId: string;
    agencyId: string;
    clientId: string;
    toolName: string;
    args?: Record<string, unknown>;
    budget?: McpWorkflowBudget;
    transportOptions?: McpTransportOptions;
    userId?: string | null;
  }): Promise<McpToolCallResult> {
    const startedAt = Date.now();
    const connection = await prisma.mcpConnection.findFirst({
      where: { id: input.connectionId, agencyId: input.agencyId },
    });
    if (!connection) {
      throw new Error("MCP connection not found for agency");
    }

    const binding = await prisma.mcpClientBinding.findFirst({
      where: {
        connectionId: input.connectionId,
        clientId: input.clientId,
        agencyId: input.agencyId,
      },
    });
    if (!binding) {
      throw new Error("MCP connection is not bound to this client");
    }

    const connectionAllowedTools = Array.isArray(connection.allowedTools)
      ? connection.allowedTools.filter((t): t is string => typeof t === "string")
      : [];
    const bindingEnabledTools = Array.isArray(binding.enabledTools)
      ? binding.enabledTools.filter((t): t is string => typeof t === "string")
      : [];

    if (!connectionAllowedTools.includes(input.toolName)) {
      throw new Error(
        `Tool "${input.toolName}" is not in connection allowedTools`
      );
    }

    if (!bindingEnabledTools.includes(input.toolName)) {
      throw new Error(
        `Tool "${input.toolName}" is not enabled for this client binding`
      );
    }

    const storedClassifications =
      connection.toolClassifications &&
      typeof connection.toolClassifications === "object"
        ? (connection.toolClassifications as Record<string, unknown>)
        : {};
    const storedClass = storedClassifications[input.toolName];
    const computedClass = classifyMcpTool(input.toolName);

    // Hard pilot write block regardless of connection.allowWriteTools
    if (storedClass === "WRITE" || computedClass === "WRITE") {
      throw new Error("External write tools are disabled for automated workflows");
    }

    const budget = input.budget ?? new McpWorkflowBudget();
    budget.reserveToolCall();

    // H1: Decrypt directly from the same consistent `connection` snapshot (never a second race-prone query)
    const authConfig = McpCredentialRepository.decryptStoredAuthConfig(
      connection.encryptedAuthConfig,
      connection.serverOrigin
    );

    try {
      // M2: Try MCP 2026-07-28 first (with mirrored headers & _meta), falling back cleanly to 2025-11-25
      let rpcCallResult: { response: JsonRpcResponse; rawResponse: OutboundResponse };
      try {
        rpcCallResult = await sendJsonRpcRequest({
          serverUrl: connection.serverUrl,
          method: "tools/call",
          params: {
            name: input.toolName,
            arguments: input.args ?? {},
          },
          protocolVersion: MCP_PROTOCOL_2026,
          authConfig,
          budget,
          transportOptions: input.transportOptions,
        });
      } catch (err) {
        if (!shouldFallbackTo2025(err)) {
          throw err;
        }
        rpcCallResult = await sendJsonRpcRequest({
          serverUrl: connection.serverUrl,
          method: "tools/call",
          params: {
            name: input.toolName,
            arguments: input.args ?? {},
          },
          protocolVersion: MCP_PROTOCOL_2025,
          authConfig,
          budget,
          transportOptions: input.transportOptions,
        });
      }
      const { response, rawResponse } = rpcCallResult;

      const durationMs = Date.now() - startedAt;
      const resultObj = response.result ?? {};
      const content = Array.isArray(resultObj.content)
        ? (resultObj.content as Array<{ type: string; text?: string; [key: string]: unknown }>)
        : [];
      const structuredContent =
        resultObj.structuredContent && typeof resultObj.structuredContent === "object"
          ? (resultObj.structuredContent as Record<string, unknown>)
          : undefined;
      const isError = Boolean(resultObj.isError);

      await Promise.all([
        UsageService.recordEvent({
          agencyId: input.agencyId,
          clientId: input.clientId,
          userId: input.userId ?? null,
          workflowType: "mcp_tool",
          provider: connection.name,
          model: input.toolName,
          creditUnits: 0,
          externalApiCalls: 1,
          durationMs,
        }),
        AuditLogService.record({
          agencyId: input.agencyId,
          userId: input.userId ?? null,
          action: "MCP_TOOL_CALLED",
          entityType: "McpConnection",
          entityId: connection.id,
          metadata: {
            clientId: input.clientId,
            toolName: input.toolName,
            serverOrigin: connection.serverOrigin,
            durationMs,
            isError,
          },
        }),
      ]);

      const provenance: McpToolProvenance = {
        connectionId: connection.id,
        connectionName: connection.name,
        serverOrigin: connection.serverOrigin,
        toolName: input.toolName,
        retrievedAt: new Date().toISOString(),
        resolvedIp: rawResponse.resolvedIp,
        durationMs,
      };

      return {
        content,
        structuredContent,
        isError,
        rawResult: resultObj,
        provenance,
      };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const sanitizedError = sanitizeProviderDiagnostic(
        error instanceof Error ? error.message : String(error)
      );

      await Promise.allSettled([
        UsageService.recordEvent({
          agencyId: input.agencyId,
          clientId: input.clientId,
          userId: input.userId ?? null,
          workflowType: "mcp_tool",
          provider: connection.name,
          model: input.toolName,
          creditUnits: 0,
          externalApiCalls: 1,
          durationMs,
        }),
        AuditLogService.record({
          agencyId: input.agencyId,
          userId: input.userId ?? null,
          action: "MCP_TOOL_CALL_FAILED",
          entityType: "McpConnection",
          entityId: connection.id,
          metadata: {
            clientId: input.clientId,
            toolName: input.toolName,
            serverOrigin: connection.serverOrigin,
            durationMs,
            error: sanitizedError,
          },
        }),
      ]);

      throw new Error(sanitizedError);
    }
  }

  /**
   * Graceful degradation wrapper for workflows so unreachable or timing-out
   * external MCP servers never crash assessments, research, or copywriting.
   */
  static async safeCallReadOnlyTool(input: {
    connectionId: string;
    agencyId: string;
    clientId: string;
    toolName: string;
    args?: Record<string, unknown>;
    budget?: McpWorkflowBudget;
    transportOptions?: McpTransportOptions;
    userId?: string | null;
  }): Promise<SafeMcpToolCallResult> {
    try {
      const data = await McpClientRuntime.callReadOnlyTool(input);
      // M8: Never treat tool-level `isError: true` payloads as trusted evidence
      if (data.isError) {
        const errText =
          data.content
            .map((c) => (typeof c.text === "string" ? c.text : ""))
            .filter(Boolean)
            .join(" ")
            .trim() || "External MCP tool reported an execution error";
        return {
          ok: false,
          error: sanitizeProviderDiagnostic(errText),
          degraded: true,
        };
      }
      return {
        ok: true,
        data,
        provenance: data.provenance,
      };
    } catch (error) {
      return {
        ok: false,
        error: sanitizeProviderDiagnostic(
          error instanceof Error ? error.message : String(error)
        ),
        degraded: true,
      };
    }
  }
}
