import { prisma } from "@/lib/prisma";

export type UsageWorkflowType =
  | "sync"
  | "assessment"
  | "research"
  | "keyword_discovery"
  | "copywriting"
  | "mcp_tool"
  | "report_email";

const INR_PER_USD = 95;

// USD per 1M tokens (planning assumptions aligned with docs/ai-product-and-operations.md)
const MODEL_RATES_USD_PER_M: Record<string, { input: number; output: number }> = {
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4o": { input: 2.5, output: 10.0 },
  "gemini-2.0-flash": { input: 0.1, output: 0.4 },
  "gemini-2.5-pro": { input: 1.5, output: 7.5 },
  "claude-3-5-haiku": { input: 0.8, output: 4.0 },
  "claude-3-5-sonnet": { input: 3.0, output: 15.0 },
  default: { input: 0.5, output: 2.0 },
};

export function estimateUsageCostInr(input: {
  workflowType: UsageWorkflowType;
  model?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  externalApiCalls?: number;
  cacheHit?: boolean;
}): number {
  if (input.cacheHit) {
    return 0;
  }

  const inTok = Math.max(0, input.inputTokens ?? 0);
  const outTok = Math.max(0, input.outputTokens ?? 0);
  const extCalls = Math.max(0, input.externalApiCalls ?? 0);

  const modelKey = (input.model ?? "default").toLowerCase();
  const rate =
    Object.entries(MODEL_RATES_USD_PER_M).find(([prefix]) => modelKey.startsWith(prefix))?.[1] ??
    MODEL_RATES_USD_PER_M.default;

  const tokenUsd = (inTok / 1_000_000) * rate.input + (outTok / 1_000_000) * rate.output;

  // Grounded search / research API overhead ($14/1,000 queries) or SES email ($0.10/1,000)
  let externalUsd = 0;
  if (input.workflowType === "research") {
    externalUsd = (extCalls / 1000) * 14;
  } else if (input.workflowType === "report_email") {
    externalUsd = (extCalls / 1000) * 0.1;
  }

  return Math.round((tokenUsd + externalUsd) * INR_PER_USD * 10000) / 10000;
}

export class UsageService {
  static async recordEvent(input: {
    agencyId: string;
    clientId?: string | null;
    userId?: string | null;
    workflowType: UsageWorkflowType;
    provider?: string | null;
    model?: string | null;
    inputTokens?: number;
    outputTokens?: number;
    externalApiCalls?: number;
    creditUnits?: number;
    durationMs?: number;
    cacheHit?: boolean;
    estimatedCostInr?: number;
  }) {
    const estimatedCostInr =
      input.estimatedCostInr ??
      estimateUsageCostInr({
        workflowType: input.workflowType,
        model: input.model,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        externalApiCalls: input.externalApiCalls,
        cacheHit: input.cacheHit,
      });

    return prisma.usageEvent.create({
      data: {
        agencyId: input.agencyId,
        clientId: input.clientId ?? null,
        userId: input.userId ?? null,
        workflowType: input.workflowType,
        provider: input.provider ?? null,
        model: input.model ?? null,
        inputTokens: input.inputTokens ?? 0,
        outputTokens: input.outputTokens ?? 0,
        externalApiCalls: input.externalApiCalls ?? 0,
        creditUnits: input.creditUnits ?? 0,
        estimatedCostInr,
        durationMs: input.durationMs ?? 0,
        cacheHit: Boolean(input.cacheHit),
      },
    });
  }

  static async getAdminUnitEconomics(days = 30) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [agencies, plans, eventsByAgency, eventsByWorkflow] = await Promise.all([
      prisma.agency.findMany({
        select: {
          id: true,
          name: true,
          plan: true,
          monthlyCogsAlertInr: true,
        },
      }),
      prisma.pricingPlan.findMany({ where: { isActive: true } }),
      prisma.usageEvent.groupBy({
        by: ["agencyId"],
        where: { createdAt: { gte: since } },
        _sum: {
          estimatedCostInr: true,
          inputTokens: true,
          outputTokens: true,
          creditUnits: true,
        },
        _count: { id: true },
      }),
      prisma.usageEvent.groupBy({
        by: ["workflowType"],
        where: { createdAt: { gte: since } },
        _sum: {
          estimatedCostInr: true,
          creditUnits: true,
        },
        _count: { id: true },
      }),
    ]);

    const planPriceByTier = new Map<string, number>();
    for (const p of plans) {
      planPriceByTier.set(p.tier, Number(p.priceMonthly));
    }

    const usageByAgency = new Map(eventsByAgency.map((e) => [e.agencyId, e]));

    const perAgency = agencies.map((agency) => {
      const agg = usageByAgency.get(agency.id);
      const estimatedCostInr = Number(agg?._sum.estimatedCostInr ?? 0);
      const planRevenueInr = planPriceByTier.get(agency.plan) ?? 1499;
      const alertThresholdInr = agency.monthlyCogsAlertInr
        ? Number(agency.monthlyCogsAlertInr)
        : Math.round(planRevenueInr * 0.5);

      return {
        agencyId: agency.id,
        agencyName: agency.name,
        plan: agency.plan,
        planRevenueInr,
        estimatedCostInr,
        grossMarginInr: Math.round((planRevenueInr - estimatedCostInr) * 100) / 100,
        eventCount: agg?._count.id ?? 0,
        creditUnits: Number(agg?._sum.creditUnits ?? 0),
        alertThresholdInr,
        cogsAlertTriggered: estimatedCostInr >= alertThresholdInr,
      };
    });

    const perWorkflow = eventsByWorkflow.map((w) => ({
      workflowType: w.workflowType,
      eventCount: w._count.id,
      creditUnits: Number(w._sum.creditUnits ?? 0),
      estimatedCostInr: Number(w._sum.estimatedCostInr ?? 0),
    }));

    return {
      windowDays: days,
      totalEstimatedCostInr: perAgency.reduce((s, a) => s + a.estimatedCostInr, 0),
      alertingAgencies: perAgency.filter((a) => a.cogsAlertTriggered),
      perAgency,
      perWorkflow,
    };
  }
}
