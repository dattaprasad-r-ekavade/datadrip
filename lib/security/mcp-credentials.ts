import { prisma } from "@/lib/prisma";
import { decryptString, encryptString, isEncrypted } from "@/lib/security/encryption";

export interface McpAuthConfig {
  bearerToken?: string;
  headers?: Record<string, string>;
  boundOrigin?: string;
}

export interface SafeMcpConnectionDto {
  id: string;
  agencyId: string;
  name: string;
  serverUrl: string;
  serverOrigin: string;
  transportType: string;
  hasAuthConfigured: boolean;
  allowedTools: string[];
  toolClassifications: Record<string, "READ" | "WRITE">;
  allowWriteTools: boolean;
  version: number;
  status: string;
  lastCheckedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const DISALLOWED_AUTH_HEADERS = new Set([
  "host",
  "connection",
  "transfer-encoding",
  "content-length",
  "cookie",
  "x-forwarded-for",
  "x-forwarded-host",
]);

function validateAndSerializeAuthConfig(
  config: McpAuthConfig | null | undefined,
  boundOrigin?: string
): string | null {
  if (!config) return null;

  const cleaned: McpAuthConfig = {};
  if (typeof config.bearerToken === "string" && config.bearerToken.trim().length > 0) {
    const token = config.bearerToken.trim();
    if (isEncrypted(token)) {
      throw new Error("Externally supplied ciphertext is not permitted for auth credentials");
    }
    if (/[\r\n]/.test(token)) {
      throw new Error("Invalid characters in bearer token");
    }
    cleaned.bearerToken = token;
  }

  if (config.headers && typeof config.headers === "object") {
    const safeHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(config.headers)) {
      const key = k.trim();
      if (!key || typeof v !== "string") continue;
      if (DISALLOWED_AUTH_HEADERS.has(key.toLowerCase())) {
        throw new Error(`Header "${key}" is not allowed in MCP auth config`);
      }
      if (isEncrypted(v)) {
        throw new Error("Externally supplied ciphertext is not permitted in auth headers");
      }
      if (/[\r\n]/.test(key) || /[\r\n]/.test(v)) {
        throw new Error(`Invalid header characters in "${key}"`);
      }
      safeHeaders[key] = v;
    }
    if (Object.keys(safeHeaders).length > 0) {
      cleaned.headers = safeHeaders;
    }
  }

  if (!cleaned.bearerToken && !cleaned.headers) {
    return null;
  }

  if (boundOrigin) {
    cleaned.boundOrigin = boundOrigin;
  }

  return encryptString(JSON.stringify(cleaned));
}

/**
 * Dedicated credential repository for outbound MCP connections.
 * Owns all encryption/decryption of `McpConnection.encryptedAuthConfig` and ensures
 * management APIs only ever receive redacted DTOs.
 */
export class McpCredentialRepository {
  static encryptForStorage(
    config: McpAuthConfig | null | undefined,
    boundOrigin?: string
  ): string | null {
    return validateAndSerializeAuthConfig(config, boundOrigin);
  }

  /**
   * Decrypts auth config directly from a single consistent `McpConnection` snapshot,
   * validating origin binding so rotated credentials can never be sent to a stale origin.
   */
  static decryptStoredAuthConfig(
    encryptedAuthConfig: string | null | undefined,
    expectedOrigin?: string
  ): McpAuthConfig | null {
    if (!encryptedAuthConfig) {
      return null;
    }
    if (!isEncrypted(encryptedAuthConfig)) {
      throw new Error("Refusing to use unencrypted MCP credential payload");
    }
    const plaintext = decryptString(encryptedAuthConfig);
    const parsed = JSON.parse(plaintext) as McpAuthConfig;
    if (expectedOrigin && parsed.boundOrigin && parsed.boundOrigin !== expectedOrigin) {
      throw new Error("Stored MCP credentials do not match connection origin");
    }
    return parsed;
  }

  /**
   * Decrypts auth config strictly for the outbound MCP runtime executor.
   */
  static async loadDecryptedAuthConfig(
    connectionId: string,
    agencyId: string
  ): Promise<McpAuthConfig | null> {
    const row = await prisma.mcpConnection.findFirst({
      where: { id: connectionId, agencyId },
      select: { encryptedAuthConfig: true, serverOrigin: true },
    });

    if (!row?.encryptedAuthConfig) {
      return null;
    }

    return this.decryptStoredAuthConfig(row.encryptedAuthConfig, row.serverOrigin);
  }

  static toSafeDto(row: {
    id: string;
    agencyId: string;
    name: string;
    serverUrl: string;
    serverOrigin: string;
    transportType: string;
    encryptedAuthConfig?: string | null;
    allowedTools: unknown;
    toolClassifications?: unknown;
    allowWriteTools: boolean;
    version: number;
    status: string;
    lastCheckedAt: Date | null;
    lastError: string | null;
    createdAt: Date;
    updatedAt: Date;
  }): SafeMcpConnectionDto {
    const allowedTools = Array.isArray(row.allowedTools)
      ? row.allowedTools.filter((t): t is string => typeof t === "string")
      : [];
    const classifications: Record<string, "READ" | "WRITE"> = {};
    if (row.toolClassifications && typeof row.toolClassifications === "object") {
      for (const [k, v] of Object.entries(row.toolClassifications as Record<string, unknown>)) {
        if (v === "READ" || v === "WRITE") {
          classifications[k] = v;
        }
      }
    }

    return {
      id: row.id,
      agencyId: row.agencyId,
      name: row.name,
      serverUrl: row.serverUrl,
      serverOrigin: row.serverOrigin,
      transportType: row.transportType,
      hasAuthConfigured: Boolean(row.encryptedAuthConfig),
      allowedTools,
      toolClassifications: classifications,
      allowWriteTools: Boolean(row.allowWriteTools),
      version: row.version,
      status: row.status,
      lastCheckedAt: row.lastCheckedAt,
      lastError: row.lastError,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
