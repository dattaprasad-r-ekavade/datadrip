import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { CampaignAssessmentService } from "@/lib/services/assessment";
import { QuotaService } from "@/lib/services/quotas";
import { WORKFLOW_BUDGETS } from "@/lib/services/ai/router";

const runSchema = z.object({
  clientId: z.string().min(1),
  days: z.number().int().min(1).max(90).optional().default(7),
});

const reviewSchema = z.object({
  insightId: z.string().min(1),
  decision: z.enum(["APPROVED", "IN_PROGRESS", "RESOLVED", "DISMISSED"]),
  managerNotes: z.string().max(2000).optional(),
});

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  let reservationId: string | undefined;
  try {
    const body = runSchema.parse(await request.json());
    const client = await prisma.client.findUnique({
      where: { id: body.clientId },
      select: { id: true, agencyId: true },
    });

    if (!client) {
      return NextResponse.json({ error: "Client not found" }, { status: 404 });
    }

    if (!canPerformAction(user, "insight:generate", client.agencyId)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const quota = await QuotaService.reserveAiCredits({
      agencyId: client.agencyId,
      clientId: client.id,
      userId: session.user.id,
      workflowType: "assessment",
      creditUnits: WORKFLOW_BUDGETS.assessment.creditUnits,
    });

    if (!quota.allowed) {
      return NextResponse.json(
        { error: quota.reason },
        { status: quota.status, headers: quota.headers }
      );
    }
    reservationId = quota.reservationId;

    const result = await CampaignAssessmentService.runGroundedAssessment({
      clientId: client.id,
      agencyId: client.agencyId,
      userId: session.user.id,
      days: body.days,
      reservationId,
    });

    return NextResponse.json(result, { status: 201, headers: quota.headers });
  } catch (error) {
    await QuotaService.releaseReservation(reservationId);
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid assessment request" }, { status: 400 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Assessment failed" },
      { status: 400 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!user?.agencyId || !canPerformAction(user, "insight:update_status", user.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const body = reviewSchema.parse(await request.json());
    const updated = await CampaignAssessmentService.reviewAssessment({
      insightId: body.insightId,
      agencyId: user.agencyId,
      userId: session.user.id,
      decision: body.decision,
      managerNotes: body.managerNotes,
    });

    if (!updated) {
      return NextResponse.json({ error: "Assessment not found" }, { status: 404 });
    }

    return NextResponse.json({ insight: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid review payload" }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to review assessment" }, { status: 400 });
  }
}
