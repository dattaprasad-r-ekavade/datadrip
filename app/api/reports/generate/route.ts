import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { ReportService } from "@/lib/services/report";
import { canPerformAction } from "@/lib/auth/rbac";
import { buildRateLimitHeaders, checkPolicyRateLimit } from "@/lib/security/rate-limit";

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as { clientId?: string; days?: number };
  if (!body.clientId) {
    return NextResponse.json({ error: "Client ID required" }, { status: 400 });
  }

  const days =
    typeof body.days === "number" && Number.isFinite(body.days)
      ? Math.min(90, Math.max(1, Math.floor(body.days)))
      : 7;

  const client = await prisma.client.findUnique({
    where: { id: body.clientId },
    select: { agencyId: true },
  });

  if (!client) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, isSuperAdmin: true, role: true },
  });

  if (!canPerformAction(user, "report:generate", client.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rate = checkPolicyRateLimit({
    scope: "agency",
    identifier: client.agencyId,
    endpoint: "reports:generate",
    limit: 30,
    windowMs: 10 * 60 * 1000,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many report generation requests. Please try again shortly." },
      { status: 429, headers: buildRateLimitHeaders(rate, 30) }
    );
  }

  try {
    const report = await ReportService.generateForClient(body.clientId, days);
    return NextResponse.json(report, { status: 201 });
  } catch (error) {
    console.error("Manual report generation failed:", error);
    return NextResponse.json({ error: "Failed to generate report" }, { status: 400 });
  }
}
