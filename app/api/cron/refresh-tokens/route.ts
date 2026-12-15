import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron-auth";
import { prisma } from "@/lib/prisma";
import { ProviderAuthService } from "@/lib/services/provider-auth";

export async function POST(request: NextRequest) {
  const authResult = verifyCronAuthorization(request);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const now = new Date();
  const googleThreshold = new Date(now.getTime() + 10 * 60 * 1000);

  // 1. Refresh expiring Google ProviderAuthorizations via per-authorization lock
  const expiringGoogleAuths = await prisma.providerAuthorization.findMany({
    where: {
      provider: "GOOGLE",
      status: "ACTIVE",
      OR: [
        { accessTokenExpiresAt: null },
        { accessTokenExpiresAt: { lt: googleThreshold } },
      ],
    },
    select: { id: true },
  });

  let googleRefreshed = 0;
  let googleFailed = 0;
  for (const auth of expiringGoogleAuths) {
    try {
      await ProviderAuthService.ensureValidGoogleToken(auth.id, { forceRefresh: true });
      googleRefreshed += 1;
    } catch (error) {
      googleFailed += 1;
      console.error("Google ProviderAuthorization refresh failed:", error);
    }
  }

  // Also refresh legacy GoogleAccount rows safely
  const legacyGoogleAccounts = await prisma.googleAccount.findMany({
    where: { tokenExpiry: { lt: googleThreshold } },
    select: { id: true },
  });
  for (const account of legacyGoogleAccounts) {
    try {
      await ProviderAuthService.ensureValidLegacyGoogleAccountToken(account.id, {
        forceRefresh: true,
      });
      googleRefreshed += 1;
    } catch (error) {
      googleFailed += 1;
      console.error("Legacy GoogleAccount refresh failed:", error);
    }
  }

  // 2. Inspect Meta authorizations explicitly (do not pretend Meta supports indefinite auto-refresh)
  const activeMetaAuths = await prisma.providerAuthorization.findMany({
    where: { provider: "META", status: "ACTIVE" },
    select: { id: true },
  });

  let metaInspected = 0;
  let metaReconnectRequired = 0;
  for (const auth of activeMetaAuths) {
    try {
      const inspection = await ProviderAuthService.inspectAndUpdateMetaAuthorization(auth.id);
      metaInspected += 1;
      if (!inspection.isValid) {
        metaReconnectRequired += 1;
      }
    } catch (error) {
      console.error("Meta token inspection failed:", error);
    }
  }

  return NextResponse.json({
    google: { refreshed: googleRefreshed, failed: googleFailed },
    meta: { inspected: metaInspected, reconnectRequired: metaReconnectRequired },
  });
}
