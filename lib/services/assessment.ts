import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCompleteAccountLocalPeriod } from "@/lib/date/periods";
import { calculateCpa, calculateRoas } from "@/lib/services/analytics";
import { generateInsightText } from "@/lib/services/ai";
import { WORKFLOW_BUDGETS, enforcePromptBudget } from "@/lib/services/ai/router";
import { UsageService } from "@/lib/services/usage";
import { QuotaService } from "@/lib/services/quotas";
import { AuditLogService } from "@/lib/services/audit";
import {
  ExternalEvidenceService,
  formatUntrustedEvidenceForPrompt,
  type ExternalEvidenceItem,
} from "@/lib/services/evidence";
import type { McpTransportOptions } from "@/lib/mcp/client";

export const assessmentOutputSchema = z.object({
  diagnosis: z.string().min(1),
  evidenceMetrics: z.array(
    z.object({
      metric: z.string(),
      platform: z.string(),
      currentValue: z.string(),
      previousValue: z.string(),
      period: z.string(),
    })
  ),
  recommendedActions: z.array(
    z.object({
      category: z.enum(["BUDGET", "TARGETING", "CREATIVE", "BIDDING", "TRACKING"]),
      action: z.string(),
      hypothesis: z.string(),
      metricToWatch: z.string(),
      reviewAfterDays: z.number().int().min(3).max(30),
    })
  ),
  confidence: z.enum(["LOW", "MEDIUM", "HIGH"]),
  expectedImpact: z.string(),
  caveats: z.array(z.string()),
});

export type GroundedAssessmentOutput = z.infer<typeof assessmentOutputSchema>;

export interface CampaignEvidenceSnapshot {
  clientId: string;
  clientName: string;
  period: { since: string; until: string; previousSince: string; previousUntil: string; timezone: string };
  hasSufficientData: boolean;
  insufficientReason?: string;
  totals: {
    currentSpend: number;
    previousSpend: number;
    currentClicks: number;
    currentImpressions: number;
    currentConversions: number;
    previousConversions: number;
    currentCpa: number | null;
    previousCpa: number | null;
    currentRoas: number | null;
    ctr: number;
    cpc: number | null;
  };
  byPlatform: Array<{
    platform: "META" | "GOOGLE";
    currentSpend: number;
    previousSpend: number;
    currentConversions: number;
    previousConversions: number;
    currentCpa: number | null;
    previousCpa: number | null;
    currentRoas: number | null;
  }>;
  topCampaigns: Array<{
    platform: "META" | "GOOGLE";
    campaignId: string;
    spend: number;
    clicks: number;
    impressions: number;
    conversions: number;
    cpa: number | null;
    roas: number | null;
  }>;
}

const MIN_CLICKS_FOR_ASSESSMENT = 5;

export class CampaignAssessmentService {
  static async buildEvidenceSnapshot(
    clientId: string,
    days = 7,
    expectedAgencyId?: string
  ): Promise<CampaignEvidenceSnapshot> {
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      include: { agency: { select: { timezone: true } } },
    });

    if (!client) {
      throw new Error("Client not found");
    }

    if (expectedAgencyId && client.agencyId !== expectedAgencyId) {
      throw new Error("Client does not belong to authorized agency");
    }

    const period = getCompleteAccountLocalPeriod(days, client.agency.timezone || "Asia/Kolkata");

    const [currentRows, previousRows] = await Promise.all([
      prisma.campaignMetric.findMany({
        where: { clientId, date: { gte: period.startDate, lte: period.endDate } },
      }),
      prisma.campaignMetric.findMany({
        where: { clientId, date: { gte: period.previousStartDate, lte: period.previousEndDate } },
      }),
    ]);

    const sumRows = (rows: typeof currentRows) => {
      let spend = 0;
      let impressions = 0;
      let clicks = 0;
      let conversions = 0;
      let convVal = 0;
      let hasRev = false;

      for (const r of rows) {
        spend += Number(r.spend);
        impressions += r.impressions;
        clicks += r.clicks;
        conversions += Number(r.conversions);
        if (r.conversionValue !== null) {
          hasRev = true;
          convVal += Number(r.conversionValue);
        }
      }
      return {
        spend,
        impressions,
        clicks,
        conversions,
        conversionValue: hasRev ? convVal : null,
      };
    };

    const cur = sumRows(currentRows);
    const prev = sumRows(previousRows);

    const platforms: Array<"GOOGLE" | "META"> = ["GOOGLE", "META"];
    const byPlatform = platforms
      .map((platform) => {
        const pCur = sumRows(currentRows.filter((r) => r.platform === platform));
        const pPrev = sumRows(previousRows.filter((r) => r.platform === platform));
        if (pCur.spend === 0 && pPrev.spend === 0 && pCur.impressions === 0) {
          return null;
        }
        return {
          platform,
          currentSpend: pCur.spend,
          previousSpend: pPrev.spend,
          currentConversions: pCur.conversions,
          previousConversions: pPrev.conversions,
          currentCpa: calculateCpa(pCur.spend, pCur.conversions),
          previousCpa: calculateCpa(pPrev.spend, pPrev.conversions),
          currentRoas: calculateRoas(pCur.spend, pCur.conversionValue),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const byCampaignMap = new Map<
      string,
      {
        platform: "META" | "GOOGLE";
        campaignId: string;
        spend: number;
        clicks: number;
        impressions: number;
        conversions: number;
        conversionValue: number;
        hasRev: boolean;
      }
    >();

    for (const r of currentRows) {
      const key = `${r.platform}:${r.campaignId}`;
      const existing = byCampaignMap.get(key) ?? {
        platform: r.platform,
        campaignId: r.campaignId,
        spend: 0,
        clicks: 0,
        impressions: 0,
        conversions: 0,
        conversionValue: 0,
        hasRev: false,
      };
      existing.spend += Number(r.spend);
      existing.clicks += r.clicks;
      existing.impressions += r.impressions;
      existing.conversions += Number(r.conversions);
      if (r.conversionValue !== null) {
        existing.hasRev = true;
        existing.conversionValue += Number(r.conversionValue);
      }
      byCampaignMap.set(key, existing);
    }

    const topCampaigns = Array.from(byCampaignMap.values())
      .sort((a, b) => b.spend - a.spend)
      .slice(0, 8)
      .map((c) => ({
        platform: c.platform,
        campaignId: c.campaignId,
        spend: c.spend,
        clicks: c.clicks,
        impressions: c.impressions,
        conversions: c.conversions,
        cpa: calculateCpa(c.spend, c.conversions),
        roas: calculateRoas(c.spend, c.hasRev ? c.conversionValue : null),
      }));

    const hasSufficientData =
      currentRows.length > 0 && (cur.spend > 0 || cur.clicks >= MIN_CLICKS_FOR_ASSESSMENT);

    return {
      clientId: client.id,
      clientName: client.name,
      period: {
        since: period.since,
        until: period.until,
        previousSince: period.previousSince,
        previousUntil: period.previousUntil,
        timezone: period.timezone,
      },
      hasSufficientData,
      insufficientReason: hasSufficientData
        ? undefined
        : `Insufficient campaign metrics for ${period.since} to ${period.until}. Sync or import data first.`,
      totals: {
        currentSpend: cur.spend,
        previousSpend: prev.spend,
        currentClicks: cur.clicks,
        currentImpressions: cur.impressions,
        currentConversions: cur.conversions,
        previousConversions: prev.conversions,
        currentCpa: calculateCpa(cur.spend, cur.conversions),
        previousCpa: calculateCpa(prev.spend, prev.conversions),
        currentRoas: calculateRoas(cur.spend, cur.conversionValue),
        ctr: cur.impressions > 0 ? (cur.clicks / cur.impressions) * 100 : 0,
        cpc: cur.clicks > 0 ? cur.spend / cur.clicks : null,
      },
      byPlatform,
      topCampaigns,
    };
  }

  static buildDeterministicAssessment(snapshot: CampaignEvidenceSnapshot): GroundedAssessmentOutput {
    const periodLabel = `${snapshot.period.since} to ${snapshot.period.until}`;
    const evidenceMetrics = snapshot.byPlatform.map((p) => ({
      metric: "Spend & CPA",
      platform: p.platform,
      currentValue: `₹${p.currentSpend.toFixed(0)} spend, ${p.currentConversions} conv (${
        p.currentCpa !== null ? `₹${p.currentCpa.toFixed(0)} CPA` : "CPA N/A"
      })`,
      previousValue: `₹${p.previousSpend.toFixed(0)} spend, ${p.previousConversions} conv (${
        p.previousCpa !== null ? `₹${p.previousCpa.toFixed(0)} CPA` : "CPA N/A"
      })`,
      period: periodLabel,
    }));

    const actions: GroundedAssessmentOutput["recommendedActions"] = [];
    const caveats: string[] = [
      "Platform-reported conversions are attributed independently per channel and are not cross-channel deduplicated.",
    ];

    if (snapshot.totals.previousSpend === 0) {
      caveats.push(
        `No prior-period baseline exists for ${snapshot.period.previousSince} to ${snapshot.period.previousUntil}; period-over-period deltas are directional only.`
      );
    }

    if (
      snapshot.totals.currentCpa !== null &&
      snapshot.totals.previousCpa !== null &&
      snapshot.totals.currentCpa > snapshot.totals.previousCpa * 1.15
    ) {
      actions.push({
        category: "TARGETING",
        action: "Audit search terms / audience segments on highest-CPA campaigns and add irrelevant exclusions.",
        hypothesis: "CPA rose more than 15% vs prior complete period, indicating traffic quality drift or saturation.",
        metricToWatch: "Cost per conversion (CPA)",
        reviewAfterDays: 7,
      });
    }

    const zeroConvSpender = snapshot.topCampaigns.find(
      (c) => c.spend > 0 && c.conversions === 0
    );
    if (zeroConvSpender) {
      actions.push({
        category: "BUDGET",
        action: `Review campaign ${zeroConvSpender.campaignId} (${zeroConvSpender.platform}) which spent ₹${zeroConvSpender.spend.toFixed(0)} with 0 conversions.`,
        hypothesis: "Reallocating wasted spend or verifying conversion tracking should improve blended CPA.",
        metricToWatch: "Conversions & Spend efficiency",
        reviewAfterDays: 7,
      });
    }

    if (actions.length === 0) {
      actions.push({
        category: "CREATIVE",
        action: "Launch a controlled A/B ad copy or creative test on the top-spend campaign while holding daily budget steady.",
        hypothesis: "Refreshing creative on active spend protects CTR before frequency fatigue sets in.",
        metricToWatch: "CTR & CPA",
        reviewAfterDays: 7,
      });
    }

    const confidence: "LOW" | "MEDIUM" | "HIGH" =
      snapshot.totals.currentConversions >= 30 && snapshot.totals.previousSpend > 0
        ? "HIGH"
        : snapshot.totals.currentConversions >= 10
          ? "MEDIUM"
          : "LOW";

    if (confidence === "LOW") {
      caveats.push("Low conversion volume in this period; avoid aggressive budget swings until more data accumulates.");
    }

    return {
      diagnosis: `Evaluated ${snapshot.clientName} across ${periodLabel}: total spend ₹${snapshot.totals.currentSpend.toFixed(0)}, ${snapshot.totals.currentConversions} conversions, CTR ${snapshot.totals.ctr.toFixed(2)}%, CPA ${
        snapshot.totals.currentCpa !== null ? `₹${snapshot.totals.currentCpa.toFixed(0)}` : "Unavailable"
      }.`,
      evidenceMetrics,
      recommendedActions: actions,
      confidence,
      expectedImpact:
        "Hypothesis to validate over the next complete 7-day cycle; compare actual CPA and qualified lead rate before scaling.",
      caveats,
    };
  }

  static async runGroundedAssessment(input: {
    clientId: string;
    agencyId: string;
    userId?: string | null;
    days?: number;
    reservationId?: string;
    includeExternalEvidence?: boolean;
    crmCsvText?: string;
    transportOptions?: McpTransportOptions;
  }) {
    const snapshot = await this.buildEvidenceSnapshot(
      input.clientId,
      input.days ?? 7,
      input.agencyId
    );
    if (!snapshot.hasSufficientData) {
      throw new Error(snapshot.insufficientReason || "Insufficient campaign data");
    }

    let externalEvidence: ExternalEvidenceItem[] = [];
    let externalEvidenceWarnings: string[] = [];
    if (input.includeExternalEvidence || input.crmCsvText) {
      const collected = await ExternalEvidenceService.collectClientEvidence({
        agencyId: input.agencyId,
        clientId: input.clientId,
        workflow: "assessment",
        period: { since: snapshot.period.since, until: snapshot.period.until },
        crmCsvText: input.crmCsvText,
        transportOptions: input.transportOptions,
        userId: input.userId,
      });
      externalEvidence = collected.items;
      externalEvidenceWarnings = collected.warnings;
    }

    const agency = await prisma.agency.findUnique({
      where: { id: input.agencyId },
      select: { aiEnabled: true },
    });

    let assessment: GroundedAssessmentOutput = this.buildDeterministicAssessment(snapshot);
    const qualifiedLeadItem = externalEvidence.find(
      (item) => typeof item.structuredMetrics?.qualifiedLeads === "number"
    );
    if (qualifiedLeadItem?.structuredMetrics?.qualifiedLeads !== undefined) {
      const qLeads = qualifiedLeadItem.structuredMetrics.qualifiedLeads;
      const cpql = qLeads > 0 ? snapshot.totals.currentSpend / qLeads : null;
      assessment.evidenceMetrics.push({
        metric: "CRM Qualified Leads (External)",
        platform: qualifiedLeadItem.sourceTitle,
        currentValue: `${qLeads} qualified leads (${cpql !== null ? `₹${cpql.toFixed(0)} CPQL` : "CPQL N/A"})`,
        previousValue: "External snapshot",
        period: `${snapshot.period.since} to ${snapshot.period.until}`,
      });
      if (snapshot.totals.currentConversions > 0 && qLeads < snapshot.totals.currentConversions * 0.5) {
        assessment.caveats.push(
          `Lead quality gap observed via ${qualifiedLeadItem.sourceUri}: ${qLeads} qualified leads vs ${snapshot.totals.currentConversions} platform-reported conversions. Verify lead qualification and search/audience quality before scaling spend.`
        );
      }
    }
    let aiProviderName = "Deterministic Evidence Engine";
    let aiModelName = "rule-v1";
    let reservationFinalized = false;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let lastProviderType: string | null = null;
    let lastModel: string | null = null;
    const startedAt = Date.now();

    if (agency?.aiEnabled) {
      const providers = await prisma.aIProvider.findMany({
        where: { isEnabled: true },
        orderBy: [{ priority: "asc" }],
      });

      if (providers.length > 0) {
        const budget = WORKFLOW_BUDGETS.assessment;
        const evidencePromptBlock = formatUntrustedEvidenceForPrompt(externalEvidence);
        const prompt = enforcePromptBudget(
          `Return ONLY valid JSON matching {diagnosis, evidenceMetrics, recommendedActions, confidence, expectedImpact, caveats} based strictly on this verified campaign snapshot:\n${JSON.stringify(snapshot)}${evidencePromptBlock ? `\n\n${evidencePromptBlock}` : ""}`,
          budget.maxPromptChars
        );

        for (const provider of providers) {
          try {
            const completion = await generateInsightText({
              provider,
              type: "OPTIMIZATION_OPPORTUNITY",
              summary: prompt,
            });
            const inTok = Math.ceil(prompt.length / 4);
            const outTok = Math.ceil(completion.text.length / 4);
            totalInputTokens += inTok;
            totalOutputTokens += outTok;
            lastProviderType = provider.provider;
            lastModel = completion.model ?? provider.model ?? "unknown";

            const jsonMatch = completion.text.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              const parsed = assessmentOutputSchema.safeParse(JSON.parse(jsonMatch[0]));
              if (parsed.success) {
                assessment = parsed.data;
                aiProviderName = provider.name;
                aiModelName = lastModel;
                break;
              }
            }
          } catch (error) {
            console.error(
              "Grounded AI assessment provider failed; falling back to deterministic evidence:",
              error
            );
          }
        }
      }
    }

    if (input.reservationId) {
      await QuotaService.finalizeReservation(input.reservationId, {
        workflowType: "assessment",
        provider: lastProviderType ?? "DETERMINISTIC",
        model: lastModel ?? aiModelName,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        durationMs: Date.now() - startedAt,
        estimatedCostInr: totalInputTokens === 0 && totalOutputTokens === 0 ? 0 : undefined,
      });
      reservationFinalized = true;
    } else if (totalInputTokens > 0 || totalOutputTokens > 0) {
      await UsageService.recordEvent({
        agencyId: input.agencyId,
        clientId: input.clientId,
        userId: input.userId,
        workflowType: "assessment",
        provider: lastProviderType,
        model: lastModel,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        creditUnits: WORKFLOW_BUDGETS.assessment.creditUnits,
        durationMs: Date.now() - startedAt,
      });
      reservationFinalized = true;
    }
    void reservationFinalized;

    const impactScore =
      assessment.confidence === "HIGH" ? 85 : assessment.confidence === "MEDIUM" ? 70 : 55;

    const insight = await prisma.insight.create({
      data: {
        clientId: input.clientId,
        type: "OPTIMIZATION_OPPORTUNITY",
        status: "PENDING",
        impactScore,
        aiProvider: aiProviderName,
        aiModel: aiModelName,
        payload: {
          assessment,
          snapshotPeriod: snapshot.period,
          externalEvidence,
          externalEvidenceWarnings,
          reviewQueueState: "PENDING",
          managerNotes: null,
        } as object,
      },
      include: {
        client: { select: { id: true, name: true } },
      },
    });

    return { insight, assessment, snapshot, externalEvidence, externalEvidenceWarnings };
  }

  static async reviewAssessment(input: {
    insightId: string;
    agencyId: string;
    userId: string;
    decision: "APPROVED" | "IN_PROGRESS" | "RESOLVED" | "DISMISSED";
    managerNotes?: string;
  }) {
    const existing = await prisma.insight.findFirst({
      where: { id: input.insightId, client: { agencyId: input.agencyId } },
    });

    if (!existing) {
      return null;
    }

    const dbStatus = input.decision === "APPROVED" ? "IN_PROGRESS" : input.decision;
    const currentPayload =
      existing.payload && typeof existing.payload === "object"
        ? (existing.payload as Record<string, unknown>)
        : {};

    const updated = await prisma.insight.update({
      where: { id: existing.id },
      data: {
        status: dbStatus,
        resolvedAt: input.decision === "RESOLVED" ? new Date() : null,
        payload: {
          ...currentPayload,
          reviewQueueState: input.decision,
          reviewedByUserId: input.userId,
          reviewedAt: new Date().toISOString(),
          managerNotes: input.managerNotes ?? currentPayload.managerNotes ?? null,
        } as object,
      },
    });

    await AuditLogService.record({
      agencyId: input.agencyId,
      userId: input.userId,
      action: `assessment.${input.decision.toLowerCase()}`,
      entityType: "Insight",
      entityId: updated.id,
      metadata: { decision: input.decision, hasNotes: Boolean(input.managerNotes) },
    });

    return updated;
  }
}
