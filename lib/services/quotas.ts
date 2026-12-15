import { prisma } from "@/lib/prisma";
import { PricingService } from "@/lib/services/pricing";
import { estimateUsageCostInr, type UsageWorkflowType } from "@/lib/services/usage";

export interface EffectiveQuotaLimits {
  clientLimit: number;
  userLimit: number;
  aiCredits: number;
  reportLimit: number;
  syncLimit: number;
  source: "plan" | "plan_with_override" | "fail_closed_default";
}

export const FAIL_CLOSED_DEFAULTS = {
  clientLimit: 5,
  userLimit: 2,
  aiCredits: 50,
  reportLimit: 20,
  syncLimit: 100,
} as const;

export interface QuotaCheckResult {
  allowed: boolean;
  status: 200 | 402 | 403 | 429;
  limit: number;
  used: number;
  remaining: number;
  reason?: string;
  headers: Record<string, string>;
}

const startOfCurrentMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

export class QuotaService {
  static async getEffectiveLimits(agencyId: string): Promise<EffectiveQuotaLimits> {
    const [agency, override] = await Promise.all([
      prisma.agency.findUnique({
        where: { id: agencyId },
        select: { id: true, plan: true },
      }),
      prisma.quotaOverride.findUnique({
        where: { agencyId },
      }),
    ]);

    const plan = agency ? await PricingService.getPlanForAgency(agency) : null;

    const base = {
      clientLimit: plan?.clientLimit ?? FAIL_CLOSED_DEFAULTS.clientLimit,
      userLimit: plan?.userLimit ?? FAIL_CLOSED_DEFAULTS.userLimit,
      aiCredits: plan?.aiCredits ?? FAIL_CLOSED_DEFAULTS.aiCredits,
      reportLimit: FAIL_CLOSED_DEFAULTS.reportLimit,
      syncLimit: FAIL_CLOSED_DEFAULTS.syncLimit,
    };

    if (override) {
      return {
        clientLimit: override.clientLimit ?? base.clientLimit,
        userLimit: override.userLimit ?? base.userLimit,
        aiCredits: override.aiCredits ?? base.aiCredits,
        reportLimit: override.reportLimit ?? base.reportLimit,
        syncLimit: override.syncLimit ?? base.syncLimit,
        source: "plan_with_override",
      };
    }

    return {
      ...base,
      source: plan && plan.id !== "default-fail-closed" ? "plan" : "fail_closed_default",
    };
  }

  static async checkClientQuota(agencyId: string): Promise<QuotaCheckResult> {
    const [limits, count] = await Promise.all([
      this.getEffectiveLimits(agencyId),
      prisma.client.count({ where: { agencyId } }),
    ]);

    const remaining = Math.max(0, limits.clientLimit - count);
    const allowed = count < limits.clientLimit;
    return {
      allowed,
      status: allowed ? 200 : 403,
      limit: limits.clientLimit,
      used: count,
      remaining,
      reason: allowed ? undefined : "Client limit reached for current plan",
      headers: {
        "X-Quota-Limit": String(limits.clientLimit),
        "X-Quota-Remaining": String(remaining),
      },
    };
  }

  static async checkUserQuota(agencyId: string): Promise<QuotaCheckResult> {
    const [limits, activeUsers, pendingInvites] = await Promise.all([
      this.getEffectiveLimits(agencyId),
      prisma.user.count({ where: { agencyId } }),
      prisma.invitation.count({
        where: { agencyId, acceptedAt: null, expiresAt: { gt: new Date() } },
      }),
    ]);

    const used = activeUsers + pendingInvites;
    const remaining = Math.max(0, limits.userLimit - used);
    const allowed = used < limits.userLimit;
    return {
      allowed,
      status: allowed ? 200 : 403,
      limit: limits.userLimit,
      used,
      remaining,
      reason: allowed ? undefined : "Team user limit reached for current plan",
      headers: {
        "X-Quota-Limit": String(limits.userLimit),
        "X-Quota-Remaining": String(remaining),
      },
    };
  }

  /**
   * Atomically checks and reserves monthly AI workflow credits inside a transaction
   * to prevent concurrent burst requests from bypassing tenant caps.
   * Supports optional `operationId` for logical deduplication (exactly one charge per logical op).
   */
  static async reserveAiCredits(input: {
    agencyId: string;
    workflowType: UsageWorkflowType;
    creditUnits: number;
    clientId?: string | null;
    userId?: string | null;
    operationId?: string;
  }): Promise<QuotaCheckResult & { reservationId?: string; deduplicated?: boolean }> {
    const limits = await this.getEffectiveLimits(input.agencyId);
    const monthStart = startOfCurrentMonth();

    return prisma.$transaction(async (tx) => {
      let existingReleasedId: string | null = null;
      if (input.operationId) {
        const existing = await tx.usageEvent.findUnique({
          where: { operationId: input.operationId },
          select: { id: true, agencyId: true, clientId: true, workflowType: true, reservationStatus: true, creditUnits: true },
        });
        if (existing) {
          if (existing.agencyId !== input.agencyId) {
            throw new Error("Cross-agency operationId conflict");
          }
          if (existing.reservationStatus !== "RELEASED") {
            const agg = await tx.usageEvent.aggregate({
              where: {
                agencyId: input.agencyId,
                reservationStatus: { in: ["RESERVED", "FINALIZED"] },
                createdAt: { gte: monthStart },
              },
              _sum: { creditUnits: true },
            });
            const used = Number(agg._sum.creditUnits ?? 0);
            const remaining = Math.max(0, limits.aiCredits - used);
            return {
              allowed: true,
              status: 200 as const,
              limit: limits.aiCredits,
              used,
              remaining,
              reservationId: existing.id,
              deduplicated: true,
              headers: {
                "X-Quota-Limit": String(limits.aiCredits),
                "X-Quota-Remaining": String(remaining),
              },
            };
          }
          // M5: Eligible RELEASED row will be transitioned back to RESERVED after quota verification
          existingReleasedId = existing.id;
        }
      }

      const agg = await tx.usageEvent.aggregate({
        where: {
          agencyId: input.agencyId,
          reservationStatus: { in: ["RESERVED", "FINALIZED"] },
          createdAt: { gte: monthStart },
        },
        _sum: { creditUnits: true },
      });

      const used = Number(agg._sum.creditUnits ?? 0);
      if (used + input.creditUnits > limits.aiCredits) {
        const remaining = Math.max(0, limits.aiCredits - used);
        return {
          allowed: false,
          status: 402 as const,
          limit: limits.aiCredits,
          used,
          remaining,
          reason: "Monthly AI credit quota exceeded for current plan",
          headers: {
            "X-Quota-Limit": String(limits.aiCredits),
            "X-Quota-Remaining": String(remaining),
          },
        };
      }

      let reservationId: string;
      if (existingReleasedId) {
        const reacquired = await tx.usageEvent.updateMany({
          where: { id: existingReleasedId, reservationStatus: "RELEASED" },
          data: {
            clientId: input.clientId ?? null,
            userId: input.userId ?? null,
            workflowType: input.workflowType,
            reservationStatus: "RESERVED",
            creditUnits: input.creditUnits,
            estimatedCostInr: 0,
            createdAt: new Date(),
          },
        });
        if (reacquired.count === 0) {
          throw new Error("Concurrent reservation state transition conflict");
        }
        reservationId = existingReleasedId;
      } else {
        const reservation = await tx.usageEvent.create({
          data: {
            agencyId: input.agencyId,
            clientId: input.clientId ?? null,
            userId: input.userId ?? null,
            workflowType: input.workflowType,
            operationId: input.operationId ?? null,
            reservationStatus: "RESERVED",
            creditUnits: input.creditUnits,
            estimatedCostInr: 0,
          },
          select: { id: true },
        });
        reservationId = reservation.id;
      }

      const newUsed = used + input.creditUnits;
      const remaining = Math.max(0, limits.aiCredits - newUsed);
      return {
        allowed: true,
        status: 200 as const,
        limit: limits.aiCredits,
        used: newUsed,
        remaining,
        reservationId,
        headers: {
          "X-Quota-Limit": String(limits.aiCredits),
          "X-Quota-Remaining": String(remaining),
        },
      };
    });
  }

  /**
   * Releases an unconsumed RESERVED credit row when the workflow fails or cannot execute.
   * Never deletes FINALIZED usage rows.
   */
  static async releaseReservation(reservationId: string | null | undefined): Promise<void> {
    if (!reservationId) return;
    await prisma.usageEvent.updateMany({
      where: {
        id: reservationId,
        reservationStatus: "RESERVED",
      },
      data: {
        reservationStatus: "RELEASED",
        creditUnits: 0,
        estimatedCostInr: 0,
      },
    });
  }

  /**
   * Finalizes a RESERVED UsageEvent with actual model/token/cost telemetry without double-charging credits.
   */
  static async finalizeReservation(
    reservationId: string | null | undefined,
    telemetry: {
      workflowType?: UsageWorkflowType;
      provider?: string | null;
      model?: string | null;
      inputTokens?: number;
      outputTokens?: number;
      externalApiCalls?: number;
      durationMs?: number;
      cacheHit?: boolean;
      estimatedCostInr?: number;
    }
  ): Promise<void> {
    if (!reservationId) return;
    const existing = await prisma.usageEvent.findUnique({
      where: { id: reservationId },
      select: { workflowType: true, reservationStatus: true },
    });
    if (!existing || existing.reservationStatus === "RELEASED") return;

    const inputTokens = telemetry.inputTokens ?? 0;
    const outputTokens = telemetry.outputTokens ?? 0;
    const workflowType = (telemetry.workflowType ?? existing.workflowType) as UsageWorkflowType;
    const estimatedCostInr =
      telemetry.estimatedCostInr ??
      estimateUsageCostInr({
        workflowType,
        model: telemetry.model,
        inputTokens,
        outputTokens,
        externalApiCalls: telemetry.externalApiCalls,
        cacheHit: telemetry.cacheHit,
      });

    await prisma.usageEvent.updateMany({
      where: {
        id: reservationId,
        reservationStatus: { in: ["RESERVED", "FINALIZED"] },
      },
      data: {
        reservationStatus: "FINALIZED",
        provider: telemetry.provider ?? undefined,
        model: telemetry.model ?? undefined,
        inputTokens,
        outputTokens,
        externalApiCalls: telemetry.externalApiCalls ?? 0,
        durationMs: telemetry.durationMs ?? 0,
        cacheHit: telemetry.cacheHit ?? false,
        estimatedCostInr,
      },
    });
  }
}
