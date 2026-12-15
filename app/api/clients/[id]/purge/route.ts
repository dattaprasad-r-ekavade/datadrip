import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { JobQueueService } from "@/lib/services/jobs";
import { AuditLogService } from "@/lib/services/audit";
import { getClientIp } from "@/lib/security/rate-limit";

const purgeSchema = z.object({
  mode: z.enum(["immediate", "scheduled_30d"]).default("scheduled_30d"),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * Schedules a 30-day post-disconnect purge job OR executes that exact job immediately
 * for a client workspace in alignment with Indian DPDP Act 2023 erasure rights.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const client = await prisma.client.findUnique({
    where: { id },
    select: { id: true, agencyId: true, name: true },
  });

  if (!client) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!canPerformAction(user, "client:delete", client.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const raw = await request.text();
    const parsed = purgeSchema.parse(raw.trim() ? JSON.parse(raw) : {});
    const runAfter =
      parsed.mode === "immediate"
        ? new Date()
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const { job } = await JobQueueService.enqueue({
      agencyId: client.agencyId,
      clientId: client.id,
      jobType: "DATA_PURGE",
      idempotencyKey: `purge:${client.id}:${parsed.mode}:${Date.now()}`,
      payload: { clientId: client.id, mode: parsed.mode },
      runAfter,
    });

    if (parsed.mode === "immediate") {
      const executed = await JobQueueService.processJobById(job.id);
      if (executed?.status !== "COMPLETED") {
        return NextResponse.json(
          {
            purged: false,
            jobId: job.id,
            status: executed?.status ?? "FAILED",
            error: executed?.lastError ?? "Purge job did not complete",
          },
          { status: 500 }
        );
      }

      await AuditLogService.record({
        agencyId: client.agencyId,
        userId: session.user.id,
        action: "client.data_purged_immediate",
        entityType: "Client",
        entityId: client.id,
        metadata: { jobId: job.id, confirmedStatus: executed.status },
        ipAddress: getClientIp(request),
      });

      return NextResponse.json({
        purged: true,
        jobId: job.id,
        mode: parsed.mode,
      });
    }

    await AuditLogService.record({
      agencyId: client.agencyId,
      userId: session.user.id,
      action: "client.data_purge_scheduled",
      entityType: "Client",
      entityId: client.id,
      metadata: { jobId: job.id, runAfter: runAfter.toISOString() },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json(
      {
        scheduled: true,
        jobId: job.id,
        mode: parsed.mode,
        purgeAfter: runAfter.toISOString(),
      },
      { status: 202 }
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid purge request" }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to schedule data purge" }, { status: 500 });
  }
}
