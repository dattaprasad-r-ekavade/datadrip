import type { InsightType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { generateInsightText } from "@/lib/services/ai";

const DEFAULT_IMPACT = 50;

const parseImpactScore = (text: string) => {
  const match = text.match(/impact score[:\s]+(\d{1,3})/i);
  if (!match) {
    return DEFAULT_IMPACT;
  }
  const value = Number(match[1]);
  if (Number.isNaN(value)) {
    return DEFAULT_IMPACT;
  }
  return Math.min(Math.max(value, 1), 100);
};

const buildSummary = (metrics: {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
}) =>
  `Spend ${metrics.spend.toFixed(2)}, impressions ${metrics.impressions}, clicks ${metrics.clicks}, conversions ${metrics.conversions}.`;

export class InsightService {
  static async generateForClient(clientId: string, type: InsightType) {
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      include: { agency: true },
    });

    if (!client) {
      throw new Error("Client not found");
    }

    if (!client.agency.aiEnabled) {
      throw new Error("AI insights are disabled for this agency");
    }

    const metricCount = await prisma.campaignMetric.count({
      where: { clientId },
    });

    if (metricCount === 0) {
      throw new Error(
        "Insufficient campaign data: sync or import metrics before generating insights"
      );
    }

    const metrics = await prisma.campaignMetric.aggregate({
      where: { clientId },
      _sum: {
        spend: true,
        impressions: true,
        clicks: true,
        conversions: true,
      },
    });

    const summaryMetrics = {
      spend: Number(metrics._sum.spend ?? 0),
      impressions: Number(metrics._sum.impressions ?? 0),
      clicks: Number(metrics._sum.clicks ?? 0),
      conversions: Number(metrics._sum.conversions ?? 0),
    };

    const summary = buildSummary(summaryMetrics);

    const providers = await prisma.aIProvider.findMany({
      where: { isEnabled: true },
      orderBy: [{ priority: "asc" }],
    });

    if (providers.length === 0) {
      throw new Error("No AI provider is configured or enabled");
    }

    let aiText: string | null = null;
    let aiProvider: string | null = null;
    let aiModel: string | null = null;
    let impactScore = DEFAULT_IMPACT;

    for (const provider of providers) {
      try {
        const completion = await generateInsightText({
          provider,
          type,
          summary,
        });
        if (completion.text?.trim()) {
          aiText = completion.text.trim();
          aiProvider = provider.name;
          aiModel = completion.model;
          impactScore = parseImpactScore(aiText);
          break;
        }
      } catch (error) {
        console.error("AI provider failed:", error);
      }
    }

    if (!aiText) {
      throw new Error("All configured AI providers failed to generate an insight");
    }

    return prisma.insight.create({
      data: {
        clientId,
        type,
        payload: {
          recommendation: aiText,
          summary,
        },
        impactScore,
        aiProvider,
        aiModel,
      },
    });
  }

  static async listForAgency(agencyId: string) {
    return prisma.insight.findMany({
      where: { client: { agencyId } },
      orderBy: { createdAt: "desc" },
      include: {
        client: {
          select: { id: true, name: true },
        },
      },
    });
  }

  static async listAll() {
    return prisma.insight.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        client: {
          select: { id: true, name: true },
        },
      },
    });
  }

  static async updateStatus(
    insightId: string,
    status: "PENDING" | "IN_PROGRESS" | "RESOLVED" | "DISMISSED",
    scope?: { agencyId?: string | null; isSuperAdmin?: boolean }
  ) {
    const resolvedAt = status === "RESOLVED" ? new Date() : null;

    if (scope?.isSuperAdmin) {
      const existing = await prisma.insight.findUnique({
        where: { id: insightId },
        select: { id: true },
      });
      if (!existing) {
        return null;
      }

      return prisma.insight.update({
        where: { id: insightId },
        data: { status, resolvedAt },
        include: {
          client: {
            select: { id: true, name: true, agencyId: true },
          },
        },
      });
    }

    if (!scope?.agencyId) {
      return null;
    }

    const result = await prisma.insight.updateMany({
      where: {
        id: insightId,
        client: { agencyId: scope.agencyId },
      },
      data: { status, resolvedAt },
    });

    if (result.count === 0) {
      return null;
    }

    return prisma.insight.findFirst({
      where: {
        id: insightId,
        client: { agencyId: scope.agencyId },
      },
      include: {
        client: {
          select: { id: true, name: true, agencyId: true },
        },
      },
    });
  }
}
