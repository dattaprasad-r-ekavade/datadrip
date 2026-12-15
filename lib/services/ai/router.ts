import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { UsageService, type UsageWorkflowType } from "@/lib/services/usage";

export type AiTaskTier = "lightweight" | "analysis" | "research";

export interface WorkflowBudgetConfig {
  tier: AiTaskTier;
  maxPromptChars: number;
  maxOutputTokens: number;
  timeoutMs: number;
  creditUnits: number;
  cacheTtlSeconds: number;
  preferredModels: string[];
}

export const WORKFLOW_BUDGETS: Record<
  Exclude<UsageWorkflowType, "sync" | "report_email">,
  WorkflowBudgetConfig
> = {
  copywriting: {
    tier: "lightweight",
    maxPromptChars: 12_000,
    maxOutputTokens: 800,
    timeoutMs: 15_000,
    creditUnits: 1,
    cacheTtlSeconds: 600,
    preferredModels: ["gemini-2.0-flash", "gpt-4o-mini", "claude-3-5-haiku"],
  },
  mcp_tool: {
    tier: "lightweight",
    maxPromptChars: 10_000,
    maxOutputTokens: 800,
    timeoutMs: 15_000,
    creditUnits: 1,
    cacheTtlSeconds: 300,
    preferredModels: ["gemini-2.0-flash", "gpt-4o-mini", "claude-3-5-haiku"],
  },
  assessment: {
    tier: "analysis",
    maxPromptChars: 24_000,
    maxOutputTokens: 1_500,
    timeoutMs: 25_000,
    creditUnits: 2,
    cacheTtlSeconds: 1_800,
    preferredModels: ["gpt-4o-mini", "gemini-2.0-flash", "claude-3-5-sonnet"],
  },
  keyword_discovery: {
    tier: "research",
    maxPromptChars: 20_000,
    maxOutputTokens: 1_800,
    timeoutMs: 25_000,
    creditUnits: 2,
    cacheTtlSeconds: 86_400,
    preferredModels: ["gemini-2.0-flash", "gpt-4o-mini"],
  },
  research: {
    tier: "research",
    maxPromptChars: 28_000,
    maxOutputTokens: 2_000,
    timeoutMs: 30_000,
    creditUnits: 3,
    cacheTtlSeconds: 21_600,
    preferredModels: ["gemini-2.5-pro", "gpt-4o", "claude-3-5-sonnet"],
  },
};

export function enforcePromptBudget(prompt: string, maxChars: number): string {
  if (prompt.length <= maxChars) {
    return prompt;
  }
  return `${prompt.slice(0, Math.max(0, maxChars - 32))}\n...[truncated to budget]`;
}

export function buildDeterministicCacheKey(workflowType: string, input: unknown): string {
  const hash = createHash("sha256")
    .update(`${workflowType}:${JSON.stringify(input)}`)
    .digest("hex");
  return `${workflowType}:${hash}`;
}

export async function runWithResponseCache<T>(options: {
  agencyId: string;
  clientId?: string | null;
  userId?: string | null;
  workflowType: Exclude<UsageWorkflowType, "sync" | "report_email">;
  cacheInput: unknown;
  fingerprint?: string;
  ttlSeconds?: number;
  /**
   * When a caller (such as QuotaService.reserveAiCredits) already owns credit metering,
   * pass `reservationId` or `skipUsageRecord: true` to guarantee single-owner billing.
   */
  reservationId?: string;
  skipUsageRecord?: boolean;
  compute: () => Promise<{
    data: T;
    provider?: string | null;
    model?: string | null;
    inputTokens?: number;
    outputTokens?: number;
    externalApiCalls?: number;
  }>;
}): Promise<{ data: T; cacheHit: boolean }> {
  const budget = WORKFLOW_BUDGETS[options.workflowType];
  const ttl = options.ttlSeconds ?? budget.cacheTtlSeconds;
  const cacheKey = buildDeterministicCacheKey(options.workflowType, {
    agencyId: options.agencyId,
    clientId: options.clientId ?? null,
    fingerprint: options.fingerprint ?? null,
    input: options.cacheInput,
  });

  const now = new Date();
  const cached = await prisma.responseCache.findUnique({
    where: { cacheKey },
  });

  // Strict tenant + client ownership check before serving cached payload
  const cacheOwnerMatches =
    cached &&
    (!cached.agencyId || cached.agencyId === options.agencyId) &&
    (!cached.clientId || cached.clientId === (options.clientId ?? null));

  if (cached && cacheOwnerMatches && cached.expiresAt > now) {
    const tasks: Array<Promise<unknown>> = [
      prisma.responseCache.update({
        where: { id: cached.id },
        data: { hitCount: { increment: 1 } },
      }),
    ];

    if (options.reservationId) {
      // Cache hit does not consume paid credits — release any pre-reserved credits
      const { QuotaService } = await import("@/lib/services/quotas");
      tasks.push(QuotaService.releaseReservation(options.reservationId));
    }

    tasks.push(
      UsageService.recordEvent({
        agencyId: options.agencyId,
        clientId: options.clientId,
        userId: options.userId,
        workflowType: options.workflowType,
        creditUnits: 0,
        estimatedCostInr: 0,
        cacheHit: true,
        durationMs: 0,
      })
    );

    await Promise.all(tasks);
    return { data: cached.payload as T, cacheHit: true };
  }

  const startedAt = Date.now();
  const computed = await options.compute();
  const durationMs = Date.now() - startedAt;

  const writes: Array<Promise<unknown>> = [
    prisma.responseCache.upsert({
      where: { cacheKey },
      update: {
        agencyId: options.agencyId,
        clientId: options.clientId ?? null,
        fingerprint: options.fingerprint ?? null,
        payload: computed.data as object,
        expiresAt: new Date(Date.now() + ttl * 1000),
      },
      create: {
        cacheKey,
        agencyId: options.agencyId,
        clientId: options.clientId ?? null,
        workflowType: options.workflowType,
        fingerprint: options.fingerprint ?? null,
        payload: computed.data as object,
        expiresAt: new Date(Date.now() + ttl * 1000),
      },
    }),
  ];

  if (options.reservationId) {
    const { QuotaService } = await import("@/lib/services/quotas");
    writes.push(
      QuotaService.finalizeReservation(options.reservationId, {
        workflowType: options.workflowType,
        provider: computed.provider,
        model: computed.model,
        inputTokens: computed.inputTokens ?? 0,
        outputTokens: computed.outputTokens ?? 0,
        externalApiCalls: computed.externalApiCalls ?? 0,
        durationMs,
        cacheHit: false,
      })
    );
  } else if (!options.skipUsageRecord) {
    writes.push(
      UsageService.recordEvent({
        agencyId: options.agencyId,
        clientId: options.clientId,
        userId: options.userId,
        workflowType: options.workflowType,
        provider: computed.provider,
        model: computed.model,
        inputTokens: computed.inputTokens ?? 0,
        outputTokens: computed.outputTokens ?? 0,
        externalApiCalls: computed.externalApiCalls ?? 0,
        creditUnits: budget.creditUnits,
        durationMs,
        cacheHit: false,
      })
    );
  }

  await Promise.all(writes);

  return { data: computed.data, cacheHit: false };
}
