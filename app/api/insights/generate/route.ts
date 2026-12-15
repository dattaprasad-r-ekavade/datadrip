import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { InsightService } from "@/lib/services/insight";
import { QuotaService } from "@/lib/services/quotas";
import { canPerformAction } from "@/lib/auth/rbac";
import { buildRateLimitHeaders, checkPolicyRateLimit } from "@/lib/security/rate-limit";
import type { InsightType } from "@prisma/client";

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as { clientId?: string; type?: InsightType };
  if (!body.clientId || !body.type) {
    return NextResponse.json({ error: "Client ID and type required" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, isSuperAdmin: true, role: true },
  });

  const client = await prisma.client.findUnique({
    where: { id: body.clientId },
    select: { agencyId: true },
  });

  if (!client) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  if (!canPerformAction(user, "insight:generate", client.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rate = checkPolicyRateLimit({
    scope: "agency",
    identifier: client.agencyId,
    endpoint: "insights:generate",
    limit: 20,
    windowMs: 10 * 60 * 1000,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many AI insight generation requests. Please try again shortly." },
      { status: 429, headers: buildRateLimitHeaders(rate, 20) }
    );
  }

  let reservationId: string | undefined;
  try {
    const quota = await QuotaService.reserveAiCredits({
      agencyId: client.agencyId,
      clientId: body.clientId,
      userId: session.user.id,
      workflowType: "assessment",
      creditUnits: 1,
    });

    if (!quota.allowed) {
      return NextResponse.json(
        { error: quota.reason ?? "AI insight limit reached for current plan" },
        { status: quota.status, headers: quota.headers }
      );
    }
    reservationId = quota.reservationId;

    const insight = await InsightService.generateForClient(body.clientId, body.type);
    return NextResponse.json(insight, { status: 201, headers: quota.headers });
  } catch (error) {
    await QuotaService.releaseReservation(reservationId);
    console.error("Failed to generate insight:", error);
    return NextResponse.json({ error: "Failed to generate insight" }, { status: 400 });
  }
}
