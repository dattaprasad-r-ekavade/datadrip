import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { ResearchService } from "@/lib/services/research";
import { QuotaService } from "@/lib/services/quotas";
import { WORKFLOW_BUDGETS } from "@/lib/services/ai/router";

const runResearchSchema = z.object({
  clientId: z.string().min(1),
  topic: z.string().trim().min(3).max(200),
  sourceUrls: z.array(z.string().min(1)).max(5).optional().default([]),
  useConnectors: z.boolean().optional().default(true),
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
  const briefs = await ResearchService.listForAgency(user.agencyId, clientId);
  return NextResponse.json({ briefs });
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
    const body = runResearchSchema.parse(await request.json());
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
      workflowType: "research",
      creditUnits: WORKFLOW_BUDGETS.research.creditUnits,
    });
    if (!quota.allowed) {
      return NextResponse.json(
        { error: quota.reason },
        { status: quota.status, headers: quota.headers }
      );
    }
    reservationId = quota.reservationId;

    const result = await ResearchService.runSourcedBrief({
      agencyId: user.agencyId,
      clientId: client.id,
      userId: session.user.id,
      topic: body.topic,
      sourceUrls: body.sourceUrls,
      useConnectors: body.useConnectors,
      reservationId,
    });

    return NextResponse.json(result, { status: 201, headers: quota.headers });
  } catch (error) {
    await QuotaService.releaseReservation(reservationId);
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid research request" }, { status: 400 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Research run failed" },
      { status: 400 }
    );
  }
}
