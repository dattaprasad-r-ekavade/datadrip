import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { AnalyticsService } from "@/lib/services/analytics";

export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true },
  });

  if (!user?.agencyId) {
    return NextResponse.json({ error: "No agency found" }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const rawDays = Number(searchParams.get("days") ?? "14");
  const days = Number.isFinite(rawDays) ? Math.min(90, Math.max(1, Math.floor(rawDays))) : 14;

  const [summary, topCampaigns, platformTrend] = await Promise.all([
    AnalyticsService.getAgencySummary(user.agencyId, days),
    AnalyticsService.getTopCampaigns(user.agencyId, days, 10),
    AnalyticsService.getPlatformSpendTrend(user.agencyId, days),
  ]);

  return NextResponse.json({
    days,
    summary,
    topCampaigns,
    platformTrend,
  });
}
