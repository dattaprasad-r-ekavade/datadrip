import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { ReportService } from "@/lib/services/report";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const report = await prisma.report.findUnique({
    where: { id },
    include: { client: { select: { agencyId: true } } },
  });

  if (!report) {
    return NextResponse.json({ error: "Report not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!canPerformAction(user, "report:generate", report.client.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let recipients: string[] | undefined;
  try {
    const raw = await request.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as { recipients?: string[] };
      if (Array.isArray(parsed.recipients)) {
        recipients = parsed.recipients.map(String);
      }
    }
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  try {
    const result = await ReportService.deliverReport(id, { recipients });
    return NextResponse.json(result, { status: result.failed > 0 ? 207 : 200 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Delivery failed" },
      { status: 400 }
    );
  }
}
