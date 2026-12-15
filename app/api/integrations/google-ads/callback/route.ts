import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { exchangeGoogleCode } from "@/lib/integrations/google-ads";
import {
  consumeOAuthAttempt,
  extractNonceFromOAuthState,
  getOAuthBindingCookieName,
  OAUTH_BINDING_COOKIE,
  sanitizeReturnTo,
} from "@/lib/integrations/oauth-state";
import { canPerformAction } from "@/lib/auth/rbac";
import { AuditLogService } from "@/lib/services/audit";

function redirectWithStatus(
  request: NextRequest,
  returnTo: string,
  params: Record<string, string>,
  cookieName?: string | null
) {
  const target = new URL(sanitizeReturnTo(returnTo), request.url);
  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }
  const response = NextResponse.redirect(target);
  if (cookieName) {
    response.cookies.delete({ name: cookieName, path: "/api/integrations" });
  }
  response.cookies.delete({ name: OAUTH_BINDING_COOKIE, path: "/api/integrations" });
  return response;
}

export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const oauthError = searchParams.get("error");
  const code = searchParams.get("code");
  const stateParam = searchParams.get("state");
  const nonce = extractNonceFromOAuthState(stateParam);
  const scopedCookieName = nonce ? getOAuthBindingCookieName(nonce) : null;
  const sessionBinding =
    (scopedCookieName ? request.cookies.get(scopedCookieName)?.value : undefined) ??
    request.cookies.get(OAUTH_BINDING_COOKIE)?.value;

  if (oauthError) {
    let returnTo = "/dashboard/clients";
    if (stateParam) {
      const consumed = await consumeOAuthAttempt({
        stateParam,
        provider: "google-ads",
        currentUserId: session.user.id,
        sessionBinding,
      });
      returnTo = consumed.ok ? consumed.attempt.returnTo : consumed.returnTo;
    }

    return redirectWithStatus(
      request,
      returnTo,
      {
        oauth_status: oauthError === "access_denied" ? "cancelled" : "error",
        oauth_provider: "google-ads",
        oauth_reason: oauthError,
      },
      scopedCookieName
    );
  }

  if (!code || !stateParam) {
    return NextResponse.json({ error: "Missing code or state" }, { status: 400 });
  }

  const consumed = await consumeOAuthAttempt({
    stateParam,
    provider: "google-ads",
    currentUserId: session.user.id,
    sessionBinding,
  });

  if (!consumed.ok) {
    return NextResponse.json({ error: consumed.error }, { status: consumed.status });
  }

  const { attempt } = consumed;

  const [user, client] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, agencyId: true, isSuperAdmin: true, role: true },
    }),
    prisma.client.findUnique({
      where: { id: attempt.clientId },
      select: { id: true, agencyId: true },
    }),
  ]);

  if (!user || !client || client.agencyId !== attempt.agencyId) {
    return NextResponse.json({ error: "Invalid OAuth state context" }, { status: 400 });
  }

  if (!canPerformAction(user, "integration:connect", client.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let tokenResponse;
  try {
    tokenResponse = await exchangeGoogleCode(code);
  } catch (err) {
    console.error("Google OAuth token exchange error:", err);
    return redirectWithStatus(
      request,
      attempt.returnTo,
      {
        oauth_status: "error",
        oauth_provider: "google-ads",
        oauth_reason: "token_exchange_failed",
      },
      scopedCookieName
    );
  }

  const tokenExpiry = new Date(Date.now() + tokenResponse.expires_in * 1000);

  // Only reuse an existing refresh token from the SAME agency and authorizing user
  const existingAuth = await prisma.providerAuthorization.findFirst({
    where: {
      agencyId: client.agencyId,
      provider: "GOOGLE",
      authorizedByUserId: session.user.id,
    },
    orderBy: { updatedAt: "desc" },
  });

  const refreshToken = tokenResponse.refresh_token ?? existingAuth?.refreshToken ?? null;
  if (!refreshToken) {
    return redirectWithStatus(
      request,
      attempt.returnTo,
      {
        oauth_status: "error",
        oauth_provider: "google-ads",
        oauth_reason: "missing_refresh_token",
      },
      scopedCookieName
    );
  }

  const authorization = existingAuth
    ? await prisma.providerAuthorization.update({
        where: { id: existingAuth.id },
        data: {
          accessToken: tokenResponse.access_token,
          refreshToken,
          grantedScopes: tokenResponse.scope ?? existingAuth.grantedScopes,
          accessTokenExpiresAt: tokenExpiry,
          status: "ACTIVE",
          lastValidatedAt: new Date(),
          lastError: null,
        },
        select: { id: true },
      })
    : await prisma.providerAuthorization.create({
        data: {
          agencyId: client.agencyId,
          provider: "GOOGLE",
          authorizedByUserId: session.user.id,
          grantedScopes: tokenResponse.scope ?? "https://www.googleapis.com/auth/adwords",
          accessToken: tokenResponse.access_token,
          refreshToken,
          accessTokenExpiresAt: tokenExpiry,
          status: "ACTIVE",
          lastValidatedAt: new Date(),
        },
        select: { id: true },
      });

  await AuditLogService.record({
    agencyId: client.agencyId,
    userId: session.user.id,
    action: "integration.google.authorized",
    entityType: "ProviderAuthorization",
    entityId: authorization.id,
    metadata: { clientId: client.id },
  });

  // Redirect to explicit ad-account selection rather than silently binding the first customer
  return redirectWithStatus(
    request,
    attempt.returnTo,
    {
      oauth_status: "select_account",
      oauth_provider: "google-ads",
      authorizationId: authorization.id,
      clientId: attempt.clientId,
    },
    scopedCookieName
  );
}
