import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import {
  exchangeForLongLivedToken,
  exchangeMetaCode,
  inspectMetaToken,
} from "@/lib/integrations/meta";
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
        provider: "meta",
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
        oauth_provider: "meta",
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
    provider: "meta",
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

  let longLived: { access_token: string; expires_in?: number };
  let inspection: Awaited<ReturnType<typeof inspectMetaToken>> | null = null;
  try {
    const shortLived = await exchangeMetaCode(code);
    longLived = await exchangeForLongLivedToken(shortLived.access_token);
    inspection = await inspectMetaToken(longLived.access_token);
  } catch (err) {
    console.error("Meta OAuth token exchange/inspection error:", err);
    return redirectWithStatus(
      request,
      attempt.returnTo,
      {
        oauth_status: "error",
        oauth_provider: "meta",
        oauth_reason: "token_exchange_failed",
      },
      scopedCookieName
    );
  }

  if (inspection && !inspection.isValid) {
    return redirectWithStatus(
      request,
      attempt.returnTo,
      {
        oauth_status: "error",
        oauth_provider: "meta",
        oauth_reason: "invalid_token",
      },
      scopedCookieName
    );
  }

  const expiresInSeconds =
    typeof longLived.expires_in === "number" && Number.isFinite(longLived.expires_in)
      ? longLived.expires_in
      : 60 * 24 * 60 * 60;
  const accessTokenExpiresAt =
    inspection?.expiresAt ?? new Date(Date.now() + expiresInSeconds * 1000);
  const dataAccessExpiresAt = inspection?.dataAccessExpiresAt ?? null;
  const providerSubject = inspection?.userId ?? null;
  const grantedScopes = inspection?.scopes.length ? inspection.scopes.join(",") : null;

  const existingAuth = await prisma.providerAuthorization.findFirst({
    where: {
      agencyId: client.agencyId,
      provider: "META",
      ...(providerSubject
        ? { providerSubject }
        : { authorizedByUserId: session.user.id }),
    },
    orderBy: { updatedAt: "desc" },
  });

  const authorization = existingAuth
    ? await prisma.providerAuthorization.update({
        where: { id: existingAuth.id },
        data: {
          authorizedByUserId: session.user.id,
          providerSubject: providerSubject ?? existingAuth.providerSubject,
          grantedScopes: grantedScopes ?? existingAuth.grantedScopes,
          accessToken: longLived.access_token,
          refreshToken: null,
          accessTokenExpiresAt,
          dataAccessExpiresAt,
          status: "ACTIVE",
          lastValidatedAt: new Date(),
          lastError: null,
        },
        select: { id: true },
      })
    : await prisma.providerAuthorization.create({
        data: {
          agencyId: client.agencyId,
          provider: "META",
          providerSubject,
          authorizedByUserId: session.user.id,
          grantedScopes,
          accessToken: longLived.access_token,
          refreshToken: null,
          accessTokenExpiresAt,
          dataAccessExpiresAt,
          status: "ACTIVE",
          lastValidatedAt: new Date(),
        },
        select: { id: true },
      });

  await AuditLogService.record({
    agencyId: client.agencyId,
    userId: session.user.id,
    action: "integration.meta.authorized",
    entityType: "ProviderAuthorization",
    entityId: authorization.id,
    metadata: { clientId: client.id, scopes: grantedScopes },
  });

  // Redirect to explicit ad-account selection rather than silently picking accounts[0]
  return redirectWithStatus(
    request,
    attempt.returnTo,
    {
      oauth_status: "select_account",
      oauth_provider: "meta",
      authorizationId: authorization.id,
      clientId: attempt.clientId,
    },
    scopedCookieName
  );
}
