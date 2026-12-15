import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { type AuthContext, createMcpAuthContext } from "@/lib/auth/context";
import { ALL_MCP_TOOL_NAMES } from "@/lib/mcp/server-tools";
import { signState } from "@/lib/security/encryption";

const MCP_TOKEN_PREFIX = "sa_mcp_";
const DEFAULT_TOKEN_TTL_DAYS = 30;
const MAX_TOKEN_TTL_DAYS = 365;
const OAUTH_CODE_TTL_MS = 5 * 60 * 1000;
const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9\-._~]{43,128}$/;

export type McpClientScopeMode = "ALL_IN_AGENCY" | "RESTRICTED";

export class McpAuthError extends Error {
  readonly httpStatus: number;
  readonly oauthError: string;
  readonly wwwAuthenticate: string;

  constructor(options: {
    message: string;
    httpStatus?: number;
    oauthError?: string;
    wwwAuthenticate?: string;
  }) {
    super(options.message);
    this.name = "McpAuthError";
    this.httpStatus = options.httpStatus ?? 401;
    this.oauthError = options.oauthError ?? "invalid_token";
    this.wwwAuthenticate = options.wwwAuthenticate ?? buildMcpWwwAuthenticateHeader();
  }
}

export function getCanonicalServerOrigin(): string {
  const configured =
    process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000";
  return new URL(configured).origin;
}

export function getCanonicalMcpOrigin(): string {
  return getCanonicalServerOrigin();
}

export function getCanonicalMcpResourceUri(): string {
  return `${getCanonicalServerOrigin()}/api/mcp`;
}

export function getProtectedResourceMetadataUrl(): string {
  return `${getCanonicalServerOrigin()}/.well-known/oauth-protected-resource`;
}

export function buildMcpWwwAuthenticateHeader(options?: {
  error?: "invalid_token" | "insufficient_scope";
  errorDescription?: string;
}): string {
  const parts = [`resource_metadata="${getProtectedResourceMetadataUrl()}"`];
  if (options?.error) {
    parts.push(`error="${options.error}"`);
  }
  if (options?.errorDescription) {
    const clean = options.errorDescription.replace(/"/g, "'");
    parts.push(`error_description="${clean}"`);
  }
  return `Bearer ${parts.join(", ")}`;
}

export function hashMcpSecret(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeAllowedTools(rawTools: unknown): string[] {
  if (!Array.isArray(rawTools)) return [];
  const valid = new Set(ALL_MCP_TOOL_NAMES);
  return Array.from(
    new Set(
      rawTools.filter(
        (t): t is string => typeof t === "string" && valid.has(t.trim())
      ).map((t) => t.trim())
    )
  );
}

async function validateScopedClientsForAgency(
  agencyId: string,
  mode: McpClientScopeMode,
  rawClientIds: unknown
): Promise<string[]> {
  if (mode === "ALL_IN_AGENCY") {
    return [];
  }
  if (!Array.isArray(rawClientIds)) {
    return [];
  }
  const normalized = Array.from(
    new Set(
      rawClientIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim())
    )
  );
  if (normalized.length === 0) {
    return [];
  }

  const owned = await prisma.client.findMany({
    where: { agencyId, id: { in: normalized } },
    select: { id: true },
  });
  if (owned.length !== normalized.length) {
    throw new Error("One or more allowedClientIds do not belong to the agency");
  }
  return normalized;
}

export async function createMcpApiToken(input: {
  agencyId: string;
  createdByUserId: string;
  name: string;
  clientScopeMode: McpClientScopeMode;
  allowedClientIds?: string[];
  allowedTools: string[];
  expiresInDays?: number;
  expiresAt?: Date;
}) {
  const allowedTools = normalizeAllowedTools(input.allowedTools);
  if (allowedTools.length === 0) {
    throw new Error("At least one valid MCP tool must be granted");
  }

  const clientScopeMode: McpClientScopeMode =
    input.clientScopeMode === "ALL_IN_AGENCY" ? "ALL_IN_AGENCY" : "RESTRICTED";
  const allowedClientIds = await validateScopedClientsForAgency(
    input.agencyId,
    clientScopeMode,
    input.allowedClientIds ?? []
  );

  const ttlDays = Math.min(
    MAX_TOKEN_TTL_DAYS,
    Math.max(1, input.expiresInDays ?? DEFAULT_TOKEN_TTL_DAYS)
  );
  const expiresAt =
    input.expiresAt ?? new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  if (expiresAt <= new Date()) {
    throw new Error("Token expiration must be in the future");
  }

  const rawToken = `${MCP_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
  const tokenPrefix = rawToken.slice(0, 11); // sa_mcp_xxxx
  const tokenHash = hashMcpSecret(rawToken);
  const audience = getCanonicalMcpResourceUri();

  const record = await prisma.mcpApiToken.create({
    data: {
      agencyId: input.agencyId,
      createdByUserId: input.createdByUserId,
      name: input.name.trim(),
      tokenPrefix,
      tokenHash,
      audience,
      clientScopeMode,
      allowedClientIds,
      allowedTools,
      expiresAt,
    },
    select: {
      id: true,
      agencyId: true,
      createdByUserId: true,
      name: true,
      tokenPrefix: true,
      audience: true,
      clientScopeMode: true,
      allowedClientIds: true,
      allowedTools: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      createdAt: true,
    },
  });

  return { token: rawToken, record };
}

export async function listMcpApiTokens(agencyId: string) {
  return prisma.mcpApiToken.findMany({
    where: { agencyId },
    select: {
      id: true,
      agencyId: true,
      createdByUserId: true,
      name: true,
      tokenPrefix: true,
      audience: true,
      clientScopeMode: true,
      allowedClientIds: true,
      allowedTools: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function revokeMcpApiToken(agencyId: string, tokenId: string) {
  const existing = await prisma.mcpApiToken.findFirst({
    where: { id: tokenId, agencyId },
    select: { id: true, revokedAt: true },
  });
  if (!existing) {
    return null;
  }
  if (existing.revokedAt) {
    return { id: existing.id, revokedAt: existing.revokedAt };
  }
  return prisma.mcpApiToken.update({
    where: { id: existing.id },
    data: { revokedAt: new Date() },
    select: { id: true, revokedAt: true },
  });
}

export async function authenticateMcpBearerToken(
  authorizationHeader: string | null
): Promise<AuthContext> {
  if (!authorizationHeader) {
    throw new McpAuthError({
      message: "Missing Authorization Bearer token",
      httpStatus: 401,
      wwwAuthenticate: buildMcpWwwAuthenticateHeader(),
    });
  }

  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  const rawToken = match?.[1]?.trim();
  if (!rawToken) {
    throw new McpAuthError({
      message: "Invalid Authorization header format",
      httpStatus: 401,
      wwwAuthenticate: buildMcpWwwAuthenticateHeader({ error: "invalid_token" }),
    });
  }

  const tokenHash = hashMcpSecret(rawToken);
  const record = await prisma.mcpApiToken.findUnique({
    where: { tokenHash },
  });

  const now = new Date();
  const canonicalResource = getCanonicalMcpResourceUri();

  if (
    !record ||
    record.revokedAt !== null ||
    record.expiresAt <= now ||
    record.audience !== canonicalResource
  ) {
    throw new McpAuthError({
      message: "Bearer token is invalid, expired, revoked, or audience-mismatched",
      httpStatus: 401,
      wwwAuthenticate: buildMcpWwwAuthenticateHeader({ error: "invalid_token" }),
    });
  }

  await prisma.mcpApiToken.update({
    where: { id: record.id },
    data: { lastUsedAt: now },
  });

  return createMcpAuthContext({
    grantId: record.id,
    agencyId: record.agencyId,
    createdByUserId: record.createdByUserId,
    clientScopeMode: record.clientScopeMode,
    allowedClientIds: record.allowedClientIds,
    allowedTools: record.allowedTools,
  });
}

export function computePkceS256Challenge(codeVerifier: string): string {
  if (!PKCE_VERIFIER_REGEX.test(codeVerifier)) {
    throw new McpAuthError({
      message: "Invalid PKCE code_verifier format",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }
  return createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function parseScopeToTools(scope: string): string[] {
  const valid = new Set(ALL_MCP_TOOL_NAMES);
  const tokens = scope
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set(tokens.filter((t) => valid.has(t))));
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function validateOAuthRedirectUri(redirectUri: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(redirectUri);
  } catch {
    throw new McpAuthError({
      message: "Invalid redirect_uri",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }

  if (parsed.username || parsed.password || parsed.hash) {
    throw new McpAuthError({
      message: "redirect_uri must not include credentials or URL fragments",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === "http:") {
    if (!LOOPBACK_HOSTS.has(host)) {
      throw new McpAuthError({
        message: "HTTP redirect_uri is only permitted for loopback clients (RFC 9700)",
        httpStatus: 400,
        oauthError: "invalid_request",
      });
    }
    return parsed;
  }

  if (parsed.protocol !== "https:") {
    throw new McpAuthError({
      message: "Unsupported redirect_uri scheme",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }

  const allowedOrigins = new Set<string>([getCanonicalMcpOrigin()]);
  const configured = process.env.MCP_OAUTH_ALLOWED_REDIRECT_ORIGINS ?? "";
  for (const raw of configured.split(",")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      allowedOrigins.add(new URL(trimmed).origin);
    } catch {
      // ignore malformed env entry
    }
  }

  if (!allowedOrigins.has(parsed.origin)) {
    throw new McpAuthError({
      message: "redirect_uri origin is not registered in allowed OAuth redirect origins",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }

  return parsed;
}

export interface OAuthConsentTxPayload {
  userId: string;
  agencyId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  requestedTools: string[];
  state?: string;
  exp: number;
}

export function createOAuthConsentTxToken(
  payload: Omit<OAuthConsentTxPayload, "exp">,
  ttlMs = 5 * 60 * 1000
): string {
  const full: OAuthConsentTxPayload = { ...payload, exp: Date.now() + ttlMs };
  const encoded = Buffer.from(JSON.stringify(full), "utf8").toString("base64url");
  const sig = signState(encoded);
  return `${encoded}.${sig}`;
}

export function verifyOAuthConsentTxToken(token: string): OAuthConsentTxPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = signState(encoded);
  if (!safeEqualStrings(sig, expected)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as OAuthConsentTxPayload;
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function createOAuthAuthorizationCode(input: {
  agencyId: string;
  userId: string;
  clientIdParam: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod?: string;
  resource: string;
  scope?: string;
  clientScopeMode: McpClientScopeMode;
  allowedClientIds?: string[];
  allowedTools: string[];
}) {
  if (!input.clientIdParam || input.clientIdParam.trim().length === 0) {
    throw new McpAuthError({
      message: "client_id is required",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }

  if (input.codeChallengeMethod && input.codeChallengeMethod !== "S256") {
    throw new McpAuthError({
      message: "Only PKCE S256 code_challenge_method is supported",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }

  if (!input.codeChallenge || input.codeChallenge.length < 43) {
    throw new McpAuthError({
      message: "Invalid PKCE code_challenge",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }

  validateOAuthRedirectUri(input.redirectUri);

  const canonicalResource = getCanonicalMcpResourceUri();
  if (input.resource !== canonicalResource) {
    throw new McpAuthError({
      message: "Requested resource does not match canonical MCP server URI",
      httpStatus: 400,
      oauthError: "invalid_target",
    });
  }

  let allowedTools = normalizeAllowedTools(input.allowedTools);
  // M9: Never grant tools outside the requested scope when scope was explicitly supplied
  if (input.scope && input.scope.trim().length > 0) {
    const requestedSet = new Set(parseScopeToTools(input.scope));
    allowedTools = allowedTools.filter((t) => requestedSet.has(t));
  }

  if (allowedTools.length === 0) {
    throw new McpAuthError({
      message: "At least one valid requested MCP tool must be authorized",
      httpStatus: 400,
      oauthError: "invalid_scope",
    });
  }

  const clientScopeMode: McpClientScopeMode =
    input.clientScopeMode === "ALL_IN_AGENCY" ? "ALL_IN_AGENCY" : "RESTRICTED";
  const allowedClientIds = await validateScopedClientsForAgency(
    input.agencyId,
    clientScopeMode,
    input.allowedClientIds ?? []
  );

  const rawCode = `sa_code_${randomBytes(32).toString("hex")}`;
  const codeHash = hashMcpSecret(rawCode);
  const expiresAt = new Date(Date.now() + OAUTH_CODE_TTL_MS);
  // M9: Always derive reported scope strictly from normalized approved tools
  const scopeString = allowedTools.join(" ");

  await prisma.mcpOAuthCode.create({
    data: {
      codeHash,
      agencyId: input.agencyId,
      userId: input.userId,
      clientIdParam: input.clientIdParam.trim(),
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      resource: canonicalResource,
      scope: scopeString,
      clientScopeMode,
      allowedClientIds,
      allowedTools,
      expiresAt,
    },
  });

  return { code: rawCode, expiresAt, scope: scopeString };
}

export async function exchangeOAuthAuthorizationCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  resource: string;
  clientId: string;
}) {
  if (!input.clientId || input.clientId.trim().length === 0) {
    throw new McpAuthError({
      message: "client_id is required for OAuth 2.1 token exchange",
      httpStatus: 400,
      oauthError: "invalid_request",
    });
  }

  const canonicalResource = getCanonicalMcpResourceUri();
  if (input.resource !== canonicalResource) {
    throw new McpAuthError({
      message: "Target resource mismatch",
      httpStatus: 400,
      oauthError: "invalid_target",
    });
  }

  const expectedChallenge = computePkceS256Challenge(input.codeVerifier);
  const codeHash = hashMcpSecret(input.code);
  const now = new Date();

  const record = await prisma.mcpOAuthCode.findUnique({
    where: { codeHash },
  });

  if (!record || record.consumedAt !== null || record.expiresAt <= now) {
    throw new McpAuthError({
      message: "Authorization code is invalid, expired, or already used",
      httpStatus: 400,
      oauthError: "invalid_grant",
    });
  }

  if (record.redirectUri !== input.redirectUri) {
    throw new McpAuthError({
      message: "redirect_uri mismatch",
      httpStatus: 400,
      oauthError: "invalid_grant",
    });
  }

  if (record.resource !== input.resource) {
    throw new McpAuthError({
      message: "resource mismatch",
      httpStatus: 400,
      oauthError: "invalid_target",
    });
  }

  if (record.clientIdParam !== input.clientId.trim()) {
    throw new McpAuthError({
      message: "client_id mismatch",
      httpStatus: 400,
      oauthError: "invalid_grant",
    });
  }

  if (!safeEqualStrings(expectedChallenge, record.codeChallenge)) {
    throw new McpAuthError({
      message: "PKCE code_verifier verification failed",
      httpStatus: 400,
      oauthError: "invalid_grant",
    });
  }

  // Atomic single-use consumption to prevent concurrent replay
  const consumed = await prisma.mcpOAuthCode.updateMany({
    where: {
      id: record.id,
      consumedAt: null,
      expiresAt: { gt: now },
    },
    data: { consumedAt: now },
  });

  if (consumed.count === 0) {
    throw new McpAuthError({
      message: "Authorization code has already been consumed",
      httpStatus: 400,
      oauthError: "invalid_grant",
    });
  }

  const allowedClientIds = Array.isArray(record.allowedClientIds)
    ? record.allowedClientIds.filter((id): id is string => typeof id === "string")
    : [];
  const allowedTools = Array.isArray(record.allowedTools)
    ? record.allowedTools.filter((t): t is string => typeof t === "string")
    : [];

  const issued = await createMcpApiToken({
    agencyId: record.agencyId,
    createdByUserId: record.userId,
    name: `OAuth Client (${record.clientIdParam})`,
    clientScopeMode:
      record.clientScopeMode === "ALL_IN_AGENCY" ? "ALL_IN_AGENCY" : "RESTRICTED",
    allowedClientIds,
    allowedTools,
  });

  const expiresInSeconds = Math.max(
    1,
    Math.floor((issued.record.expiresAt.getTime() - Date.now()) / 1000)
  );

  return {
    access_token: issued.token,
    token_type: "Bearer" as const,
    expires_in: expiresInSeconds,
    scope: record.scope,
    tokenId: issued.record.id,
  };
}
