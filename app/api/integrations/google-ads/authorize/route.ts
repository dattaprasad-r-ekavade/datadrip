import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { buildGoogleAuthUrl } from "@/lib/integrations/google-ads";
import {
  createOAuthAttempt,
  getOAuthBindingCookieName,
  sanitizeReturnTo,
} from "@/lib/integrations/oauth-state";
import { canPerformAction } from "@/lib/auth/rbac";

export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const clientId = searchParams.get("clientId");
  const returnTo = sanitizeReturnTo(searchParams.get("returnTo"));

  if (!clientId) {
    return NextResponse.json({ error: "Client ID required" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, isSuperAdmin: true, role: true },
  });

  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { agencyId: true },
  });

  if (!client) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  if (!canPerformAction(user, "integration:connect", client.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const attempt = await createOAuthAttempt({
    provider: "google-ads",
    agencyId: client.agencyId,
    clientId,
    initiatingUserId: session.user.id,
    returnTo,
  });

  const url = buildGoogleAuthUrl(attempt.state);
  const response = NextResponse.redirect(url);
  response.cookies.set(getOAuthBindingCookieName(attempt.nonce), attempt.sessionBinding, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/integrations",
    maxAge: 600,
  });
  return response;
}
