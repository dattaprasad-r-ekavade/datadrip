import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { CopywritingService, exportAdCopyDraftCsv } from "@/lib/services/copywriting";
import { QuotaService } from "@/lib/services/quotas";
import { WORKFLOW_BUDGETS } from "@/lib/services/ai/router";

const createDraftSchema = z.object({
  clientId: z.string().min(1),
  channel: z.enum(["GOOGLE", "META"]),
  brief: z.string().min(5).max(2000),
  language: z.string().max(40).optional(),
  targetKeywords: z.string().max(500).optional(),
  offer: z.string().max(200).optional(),
  targetAudience: z.string().max(200).optional(),
});

const statusSchema = z.object({
  draftId: z.string().min(1),
  status: z.enum(["REVIEWED", "APPROVED", "EXPORTED"]),
});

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
  const clientId = searchParams.get("clientId") || undefined;
  const exportId = searchParams.get("exportId");

  if (exportId) {
    const draft = await prisma.adCopyDraft.findFirst({
      where: { id: exportId, agencyId: user.agencyId },
    });
    if (!draft) {
      return NextResponse.json({ error: "Draft not found" }, { status: 404 });
    }
    const csv = exportAdCopyDraftCsv(draft);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="ad-copy-${draft.id}.csv"`,
      },
    });
  }

  const drafts = await prisma.adCopyDraft.findMany({
    where: {
      agencyId: user.agencyId,
      ...(clientId ? { clientId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json({ drafts });
}

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!user?.agencyId || !canPerformAction(user, "insight:generate", user.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let reservationId: string | undefined;
  try {
    const body = createDraftSchema.parse(await request.json());
    const client = await prisma.client.findFirst({
      where: { id: body.clientId, agencyId: user.agencyId },
      select: { id: true },
    });
    if (!client) {
      return NextResponse.json({ error: "Client not found in agency" }, { status: 404 });
    }

    const quota = await QuotaService.reserveAiCredits({
      agencyId: user.agencyId,
      clientId: client.id,
      userId: session.user.id,
      workflowType: "copywriting",
      creditUnits: WORKFLOW_BUDGETS.copywriting.creditUnits,
    });
    if (!quota.allowed) {
      return NextResponse.json(
        { error: quota.reason },
        { status: quota.status, headers: quota.headers }
      );
    }
    reservationId = quota.reservationId;

    const result = await CopywritingService.createDraft({
      agencyId: user.agencyId,
      clientId: client.id,
      channel: body.channel,
      brief: body.brief,
      language: body.language,
      targetKeywords: body.targetKeywords,
      offer: body.offer,
      targetAudience: body.targetAudience,
    });

    return NextResponse.json(result, { status: 201, headers: quota.headers });
  } catch (error) {
    await QuotaService.releaseReservation(reservationId);
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid copywriting brief" }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to generate ad copy draft" }, { status: 500 });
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
    const body = statusSchema.parse(await request.json());
    const updated = await CopywritingService.updateDraftStatus({
      draftId: body.draftId,
      agencyId: user.agencyId,
      userId: session.user.id,
      status: body.status,
    });

    if (!updated) {
      return NextResponse.json({ error: "Draft not found" }, { status: 404 });
    }

    return NextResponse.json({ draft: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid draft status update" }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to update draft" }, { status: 400 });
  }
}
