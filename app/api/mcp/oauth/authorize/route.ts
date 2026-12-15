import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { AuditLogService } from "@/lib/services/audit";
import {
  McpAuthError,
  createOAuthAuthorizationCode,
  createOAuthConsentTxToken,
  getCanonicalMcpOrigin,
  getCanonicalMcpResourceUri,
  parseScopeToTools,
  validateOAuthRedirectUri,
  verifyOAuthConsentTxToken,
} from "@/lib/mcp/server-auth";
import { ALL_MCP_TOOL_NAMES } from "@/lib/mcp/server-tools";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const approveSchema = z.object({
  consentToken: z.string().min(10),
  clientScopeMode: z.enum(["ALL_IN_AGENCY", "RESTRICTED"]).default("RESTRICTED"),
  allowedClientIds: z.array(z.string().min(1)).optional().default([]),
  allowedTools: z.array(z.string().min(1)).optional(),
  responseMode: z.enum(["json", "redirect"]).optional(),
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

  if (!user.agencyId || !canPerformAction(user, "mcp:manage_tokens", user.agencyId)) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const { searchParams } = new URL(request.url);
  const responseType = searchParams.get("response_type");
  const clientId = searchParams.get("client_id");
  const redirectUri = searchParams.get("redirect_uri");
  const codeChallenge = searchParams.get("code_challenge");
  const codeChallengeMethod = searchParams.get("code_challenge_method");
  const resource = searchParams.get("resource");
  const scope = searchParams.get("scope") ?? "";
  const state = searchParams.get("state") ?? undefined;

  if (responseType !== "code") {
    return NextResponse.json(
      { error: "unsupported_response_type", error_description: "Only response_type=code is supported" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  if (!clientId || !redirectUri || !codeChallenge || !resource) {
    return NextResponse.json(
      { error: "invalid_request", error_description: "Missing required OAuth 2.1 parameters" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  if (codeChallengeMethod !== "S256" || codeChallenge.length < 43) {
    return NextResponse.json(
      { error: "invalid_request", error_description: "PKCE S256 code_challenge is required" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  if (resource !== getCanonicalMcpResourceUri()) {
    return NextResponse.json(
      { error: "invalid_target", error_description: "Resource does not match canonical MCP URI" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    validateOAuthRedirectUri(redirectUri);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid redirect_uri";
    return NextResponse.json(
      { error: "invalid_request", error_description: msg },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const requestedTools = parseScopeToTools(scope);
  const consentToken = createOAuthConsentTxToken({
    userId: user.id,
    agencyId: user.agencyId,
    clientId,
    redirectUri,
    codeChallenge,
    resource,
    requestedTools,
    state,
  });

  return NextResponse.json(
    {
      valid: true,
      consentToken,
      agencyId: user.agencyId,
      clientId,
      redirectUri,
      resource,
      state,
      requestedTools,
      availableTools: [...ALL_MCP_TOOL_NAMES],
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

export async function POST(request: NextRequest) {
  // CSRF Origin validation for cookie-authenticated consent approval
  const origin = request.headers.get("origin");
  if (origin && origin !== getCanonicalMcpOrigin()) {
    return NextResponse.json(
      { error: "invalid_request", error_description: "Cross-origin consent approval rejected" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let rawBody: Record<string, unknown>;
  try {
    rawBody = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "invalid_request", error_description: "Invalid JSON body" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = approveSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_request",
        error_description: "Valid consentToken and authorization selections are required",
        details: parsed.error.flatten(),
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const tx = verifyOAuthConsentTxToken(parsed.data.consentToken);
  if (!tx) {
    return NextResponse.json(
      { error: "invalid_request", error_description: "Consent transaction token is invalid or expired" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (tx.userId !== user.id || (!user.isSuperAdmin && tx.agencyId !== user.agencyId)) {
    return NextResponse.json(
      { error: "access_denied", error_description: "Consent token does not match authenticated admin" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  if (!canPerformAction(user, "mcp:manage_tokens", tx.agencyId)) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  // M9: Intersect approved tools with requestedTools when scopes were requested
  const requestedSet = new Set(tx.requestedTools);
  const candidateTools =
    parsed.data.allowedTools && parsed.data.allowedTools.length > 0
      ? parsed.data.allowedTools
      : tx.requestedTools;
  const approvedTools =
    requestedSet.size > 0
      ? candidateTools.filter((t) => requestedSet.has(t))
      : candidateTools;

  try {
    const issued = await createOAuthAuthorizationCode({
      agencyId: tx.agencyId,
      userId: user.id,
      clientIdParam: tx.clientId,
      redirectUri: tx.redirectUri,
      codeChallenge: tx.codeChallenge,
      codeChallengeMethod: "S256",
      resource: tx.resource,
      scope: tx.requestedTools.length > 0 ? tx.requestedTools.join(" ") : undefined,
      clientScopeMode: parsed.data.clientScopeMode,
      allowedClientIds: parsed.data.allowedClientIds,
      allowedTools: approvedTools,
    });

    await AuditLogService.record({
      agencyId: tx.agencyId,
      userId: user.id,
      action: "mcp.oauth.code_issued",
      entityType: "McpOAuthCode",
      metadata: {
        clientIdParam: tx.clientId,
        redirectUri: tx.redirectUri,
        clientScopeMode: parsed.data.clientScopeMode,
        scope: issued.scope,
      },
    });

    const redirectUrl = new URL(tx.redirectUri);
    redirectUrl.searchParams.set("code", issued.code);
    if (tx.state) {
      redirectUrl.searchParams.set("state", tx.state);
    }

    const wantsBrowserRedirect =
      parsed.data.responseMode === "redirect" ||
      (parsed.data.responseMode !== "json" &&
        (request.headers.get("accept") ?? "").includes("text/html"));

    if (wantsBrowserRedirect) {
      return NextResponse.redirect(redirectUrl.toString(), {
        status: 302,
        headers: NO_STORE_HEADERS,
      });
    }

    return NextResponse.json(
      {
        code: issued.code,
        state: tx.state ?? null,
        redirectUri: redirectUrl.toString(),
        expiresAt: issued.expiresAt.toISOString(),
        scope: issued.scope,
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof McpAuthError) {
      return NextResponse.json(
        { error: err.oauthError, error_description: err.message },
        { status: err.httpStatus, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: "invalid_request",
        error_description:
          err instanceof Error ? err.message : "Failed to issue authorization code",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
}
