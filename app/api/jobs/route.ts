import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { JobQueueService } from "@/lib/services/jobs";
import { buildRateLimitHeaders, checkPolicyRateLimit } from "@/lib/security/rate-limit";

const enqueueSchema = z.discriminatedUnion("jobType", [
  z.object({
    jobType: z.literal("SYNC_INCREMENTAL"),
    clientId: z.string().min(1),
    idempotencyKey: z.string().min(4).max(160).optional(),
    days: z.number().int().min(1).max(30).optional().default(7),
  }),
  z.object({
    jobType: z.literal("SYNC_BACKFILL"),
    clientId: z.string().min(1),
    idempotencyKey: z.string().min(4).max(160).optional(),
    days: z.number().int().min(7).max(90).optional().default(30),
  }),
  z.object({
    jobType: z.literal("GENERATE_REPORT"),
    clientId: z.string().min(1),
    idempotencyKey: z.string().min(4).max(160).optional(),
    days: z.number().int().min(1).max(90).optional().default(7),
  }),
  z.object({
    jobType: z.literal("DELIVER_REPORT"),
    reportId: z.string().min(1),
    idempotencyKey: z.string().min(4).max(160).optional(),
  }),
  z.object({
    jobType: z.literal("AI_ASSESSMENT"),
    clientId: z.string().min(1),
    idempotencyKey: z.string().min(4).max(160).optional(),
    days: z.number().int().min(1).max(90).optional().default(7),
  }),
  z.object({
    jobType: z.literal("SOURCED_RESEARCH"),
    clientId: z.string().min(1),
    idempotencyKey: z.string().min(4).max(160).optional(),
    topic: z.string().min(3).max(200),
    sourceUrls: z.array(z.string().min(1)).min(1).max(5),
  }),
  z.object({
    jobType: z.literal("AD_COPYWRITING"),
    clientId: z.string().min(1),
    idempotencyKey: z.string().min(4).max(160).optional(),
    channel: z.enum(["GOOGLE", "META"]),
    brief: z.string().min(5).max(2000),
    language: z.string().max(40).optional(),
    targetKeywords: z.string().max(500).optional(),
  }),
]);

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, isSuperAdmin: true },
  });

  if (!user?.agencyId && !user?.isSuperAdmin) {
    return NextResponse.json({ error: "No agency found" }, { status: 400 });
  }

  const [jobs, health] = await Promise.all([
    prisma.backgroundJob.findMany({
      where: user.isSuperAdmin ? {} : { agencyId: user.agencyId! },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    JobQueueService.getQueueHealth(user.isSuperAdmin ? undefined : user.agencyId!),
  ]);

  return NextResponse.json({ jobs, health });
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

  if (!user?.agencyId || !canPerformAction(user, "sync:trigger", user.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rate = checkPolicyRateLimit({
    scope: "agency",
    identifier: user.agencyId,
    endpoint: "jobs:enqueue",
    limit: 60,
    windowMs: 10 * 60 * 1000,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many background jobs queued. Please try again shortly." },
      { status: 429, headers: buildRateLimitHeaders(rate, 60) }
    );
  }

  try {
    const body = enqueueSchema.parse(await request.json());

    let verifiedClientId: string | null = null;
    let serverPayload: Record<string, unknown> = {};

    if (body.jobType === "DELIVER_REPORT") {
      const report = await prisma.report.findFirst({
        where: { id: body.reportId, client: { agencyId: user.agencyId } },
        select: { id: true, clientId: true },
      });
      if (!report) {
        return NextResponse.json({ error: "Report not found in agency" }, { status: 404 });
      }
      verifiedClientId = report.clientId;
      serverPayload = { reportId: report.id };
    } else {
      const client = await prisma.client.findFirst({
        where: { id: body.clientId, agencyId: user.agencyId },
        select: { id: true },
      });
      if (!client) {
        return NextResponse.json({ error: "Client not found in agency" }, { status: 404 });
      }
      verifiedClientId = client.id;

      if (body.jobType === "SYNC_INCREMENTAL" || body.jobType === "SYNC_BACKFILL" || body.jobType === "GENERATE_REPORT") {
        serverPayload = { clientId: client.id, days: body.days };
      } else if (body.jobType === "AI_ASSESSMENT") {
        serverPayload = { clientId: client.id, days: body.days, userId: session.user.id };
      } else if (body.jobType === "SOURCED_RESEARCH") {
        serverPayload = {
          clientId: client.id,
          topic: body.topic,
          sourceUrls: body.sourceUrls,
          userId: session.user.id,
        };
      } else if (body.jobType === "AD_COPYWRITING") {
        serverPayload = {
          clientId: client.id,
          channel: body.channel,
          brief: body.brief,
          language: body.language,
          targetKeywords: body.targetKeywords,
        };
      }
    }

    const { job, deduplicated } = await JobQueueService.enqueue({
      agencyId: user.agencyId,
      clientId: verifiedClientId,
      jobType: body.jobType,
      idempotencyKey: body.idempotencyKey,
      payload: serverPayload,
    });

    return NextResponse.json(
      { jobId: job.id, status: job.status, deduplicated },
      { status: 202 }
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid job request", details: error.flatten() },
        { status: 400 }
      );
    }
    return NextResponse.json({ error: "Failed to enqueue job" }, { status: 500 });
  }
}
