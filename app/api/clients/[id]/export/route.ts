import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { AuditLogService } from "@/lib/services/audit";
import { getClientIp } from "@/lib/security/rate-limit";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * Portable JSON data export for a client workspace (zero secrets or OAuth tokens included).
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const client = await prisma.client.findUnique({
    where: { id },
    select: {
      id: true,
      agencyId: true,
      name: true,
      reportRecipients: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  if (!client) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, isSuperAdmin: true },
  });

  if (!user?.isSuperAdmin && user?.agencyId !== client.agencyId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [metrics, reports, insights, drafts, research] = await Promise.all([
    prisma.campaignMetric.findMany({
      where: { clientId: client.id },
      orderBy: { date: "asc" },
    }),
    prisma.report.findMany({
      where: { clientId: client.id },
      select: {
        id: true,
        periodStart: true,
        periodEnd: true,
        periodKey: true,
        summary: true,
        status: true,
        sentAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.insight.findMany({
      where: { clientId: client.id },
      orderBy: { createdAt: "desc" },
    }),
    prisma.adCopyDraft.findMany({
      where: { clientId: client.id },
      orderBy: { createdAt: "desc" },
    }),
    prisma.researchBrief.findMany({
      where: { clientId: client.id },
      include: { sources: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  await AuditLogService.record({
    agencyId: client.agencyId,
    userId: session.user.id,
    action: "client.data_exported",
    entityType: "Client",
    entityId: client.id,
    metadata: { metricCount: metrics.length, reportCount: reports.length },
    ipAddress: getClientIp(request),
  });

  const payload = {
    exportedAt: new Date().toISOString(),
    client,
    metrics,
    reports,
    insights,
    adCopyDrafts: drafts,
    researchBriefs: research,
  };

  return new NextResponse(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="superadverts-export-${client.id}.json"`,
    },
  });
}
