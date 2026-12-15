import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron-auth";
import { prisma } from "@/lib/prisma";
import { JobQueueService } from "@/lib/services/jobs";

/**
 * Vercel Cron invokes scheduled paths via HTTP GET.
 * Both GET and POST are supported here behind timing-safe CRON_SECRET verification;
 * this dispatcher only enqueues one idempotent job per due account (and optionally drains a bounded batch).
 */
async function handleDispatch(request: NextRequest) {
  const authResult = verifyCronAuthorization(request);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const todayKey = new Date().toISOString().slice(0, 10);
  const clients = await prisma.client.findMany({
    where: {
      OR: [
        { metaAccount: { isNot: null } },
        { googleAccount: { isNot: null } },
        { adAccountLinks: { some: { status: "CONNECTED" } } },
      ],
    },
    select: { id: true, agencyId: true },
  });

  let enqueued = 0;
  let deduplicated = 0;

  for (const client of clients) {
    const res = await JobQueueService.enqueue({
      agencyId: client.agencyId,
      clientId: client.id,
      jobType: "SYNC_INCREMENTAL",
      providerKey: "ad_sync",
      idempotencyKey: `daily-sync:${client.id}:${todayKey}`,
      payload: { clientId: client.id, days: 7 },
    });
    if (res.deduplicated) {
      deduplicated += 1;
    } else {
      enqueued += 1;
    }
  }

  const { searchParams } = new URL(request.url);
  const shouldDrain = searchParams.get("drain") === "true";
  const drainSummary = shouldDrain ? await JobQueueService.processDueJobs({ maxJobs: 10 }) : null;

  return NextResponse.json({
    dateKey: todayKey,
    enqueued,
    deduplicated,
    drainSummary,
  });
}

export async function GET(request: NextRequest) {
  return handleDispatch(request);
}

export async function POST(request: NextRequest) {
  return handleDispatch(request);
}
