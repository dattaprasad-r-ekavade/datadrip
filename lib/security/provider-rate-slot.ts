import { prisma } from "@/lib/prisma";

export interface RateSlotResult {
  allowed: boolean;
  waitMs: number;
  dailyCount: number;
  dailyLimit?: number;
  reason?: string;
}

const todayUtcYmd = () => new Date().toISOString().slice(0, 10);

/**
 * Shared DB-backed atomic rate-slot coordinator.
 * Works across serverless / multi-instance workers without relying on process-local memory.
 *
 * - Enforces minimum inter-request spacing (`minIntervalMs`, e.g. 1000ms for Google Keyword Planner)
 * - Enforces optional daily operation caps (`dailyLimit`, e.g. 15,000 Google Basic ops/day)
 * - Never sleeps inside the database transaction; callers wait outside if `waitMs > 0`.
 */
export async function acquireProviderRateSlot(input: {
  slotKey: string;
  minIntervalMs: number;
  dailyLimit?: number;
}): Promise<RateSlotResult> {
  const now = new Date();
  const today = todayUtcYmd();

  return prisma.$transaction(async (tx) => {
    const existing = await tx.providerRateSlot.findUnique({
      where: { slotKey: input.slotKey },
    });

    const isSameDay = existing?.dailyWindowDate === today;
    const currentDailyCount = isSameDay ? existing.dailyCount : 0;

    if (input.dailyLimit !== undefined && currentDailyCount >= input.dailyLimit) {
      return {
        allowed: false,
        waitMs: 0,
        dailyCount: currentDailyCount,
        dailyLimit: input.dailyLimit,
        reason: `Daily provider quota (${input.dailyLimit}) exhausted for ${input.slotKey}`,
      };
    }

    const baseTimeMs =
      existing && existing.nextAvailableAt.getTime() > now.getTime()
        ? existing.nextAvailableAt.getTime()
        : now.getTime();
    const waitMs = Math.max(0, baseTimeMs - now.getTime());
    const nextAvailableAt = new Date(baseTimeMs + input.minIntervalMs);
    const nextDailyCount = currentDailyCount + 1;

    await tx.providerRateSlot.upsert({
      where: { slotKey: input.slotKey },
      update: {
        nextAvailableAt,
        dailyCount: nextDailyCount,
        dailyWindowDate: today,
      },
      create: {
        slotKey: input.slotKey,
        nextAvailableAt,
        dailyCount: nextDailyCount,
        dailyWindowDate: today,
      },
    });

    return {
      allowed: true,
      waitMs,
      dailyCount: nextDailyCount,
      dailyLimit: input.dailyLimit,
    };
  });
}

/**
 * Shared DB-backed fixed-window counter for distributed MCP / API rate limiting.
 */
export async function checkDistributedRateLimit(input: {
  bucketKey: string;
  limit: number;
  windowSeconds: number;
}): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  const nowMs = Date.now();
  const windowBucket = Math.floor(nowMs / (input.windowSeconds * 1000));
  const slotKey = `rl:${input.bucketKey}:${windowBucket}`;
  const windowEnd = new Date((windowBucket + 1) * input.windowSeconds * 1000);
  const windowDateTag = String(windowBucket);

  const count = await prisma.$transaction(async (tx) => {
    // Opportunistically prune expired fixed-window rate-limit rows to prevent unbounded table growth
    await tx.providerRateSlot.deleteMany({
      where: {
        slotKey: { startsWith: "rl:" },
        nextAvailableAt: { lt: new Date(nowMs) },
      },
    });

    const existing = await tx.providerRateSlot.findUnique({
      where: { slotKey },
    });
    if (!existing) {
      await tx.providerRateSlot.create({
        data: {
          slotKey,
          nextAvailableAt: windowEnd,
          dailyCount: 1,
          dailyWindowDate: windowDateTag,
        },
      });
      return 1;
    }
    const updated = await tx.providerRateSlot.update({
      where: { slotKey },
      data: { dailyCount: { increment: 1 } },
      select: { dailyCount: true },
    });
    return updated.dailyCount;
  });

  const allowed = count <= input.limit;
  const remaining = Math.max(0, input.limit - count);
  const retryAfterSeconds = Math.max(1, Math.ceil((windowEnd.getTime() - nowMs) / 1000));

  return { allowed, remaining, retryAfterSeconds };
}
