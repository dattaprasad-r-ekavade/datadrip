import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { ReportService } from "@/lib/services/report";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(_request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!canPerformAction(user, "report:generate")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const approved = await ReportService.approveReport(id, {
      userId: session.user.id,
      agencyId: user?.agencyId ?? null,
      isSuperAdmin: Boolean(user?.isSuperAdmin),
    });

    if (!approved) {
      return NextResponse.json({ error: "Report not found" }, { status: 404 });
    }

    return NextResponse.json({ report: approved });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.json({ error: "Failed to approve report" }, { status: 400 });
  }
}
