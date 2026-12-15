import { prisma } from "@/lib/prisma";
import { getCompleteAccountLocalPeriod } from "@/lib/date/periods";

export interface PlatformBreakdown {
  platform: "META" | "GOOGLE";
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number | null;
  roas: number | null;
  cpa: number | null;
}

export interface SyncFreshnessSummary {
  lastSyncedAt: string | null;
  staleAccountCount: number;
  failedAccountCount: number;
  period: { since: string; until: string; timezone: string };
}

export interface AgencySummary {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number | null;
  ctr: number;
  roas: number | null;
  roasCoveragePct: number | null;
  mixedCurrencies: boolean;
  currencies: string[];
  cpa: number | null;
  spendChangePct: number | null;
  byPlatform: PlatformBreakdown[];
  attributionNotice: string;
  freshness: SyncFreshnessSummary;
}

export interface CampaignSummary {
  platform: "META" | "GOOGLE";
  campaignId: string;
  campaignName?: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number | null;
  roas: number | null;
  cpa: number | null;
}

const ATTRIBUTION_NOTICE =
  "Google Ads and Meta Ads conversions are attributed independently by each platform and are not deduplicated across channels.";
const STALE_THRESHOLD_MS = 36 * 60 * 60 * 1000;

const percentChange = (current: number, previous: number) => {
  if (previous === 0) {
    return null;
  }
  return ((current - previous) / previous) * 100;
};

export const calculateRoas = (
  totalSpend: number,
  totalConversionValue: number | null
): number | null => {
  if (totalConversionValue === null || totalSpend <= 0) {
    return null;
  }
  return totalConversionValue / totalSpend;
};

export const calculateCpa = (totalSpend: number, totalConversions: number): number | null => {
  if (totalConversions <= 0) {
    return null;
  }
  return totalSpend / totalConversions;
};

async function getAgencyTimezone(agencyId: string): Promise<string> {
  const agency = await prisma.agency.findUnique({
    where: { id: agencyId },
    select: { timezone: true },
  });
  return agency?.timezone || "Asia/Kolkata";
}

export class AnalyticsService {
  static async getAgencySummary(
    agencyId: string,
    days = 7,
    options?: { includeToday?: boolean }
  ): Promise<AgencySummary> {
    const timezone = await getAgencyTimezone(agencyId);
    const period = getCompleteAccountLocalPeriod(days, timezone, {
      includeToday: options?.includeToday,
    });

    const [
      current,
      revenueTracked,
      currencyGroups,
      platformGroups,
      platformRevenueTracked,
      previous,
      latestMetric,
      metaAccounts,
      googleAccounts,
      adAccountLinks,
    ] = await Promise.all([
      prisma.campaignMetric.aggregate({
        where: {
          date: { gte: period.startDate, lte: period.endDate },
          client: { agencyId },
        },
        _sum: {
          spend: true,
          impressions: true,
          clicks: true,
          conversions: true,
          conversionValue: true,
        },
        _count: {
          conversionValue: true,
        },
      }),
      prisma.campaignMetric.aggregate({
        where: {
          date: { gte: period.startDate, lte: period.endDate },
          client: { agencyId },
          conversionValue: { not: null },
        },
        _sum: {
          spend: true,
          conversionValue: true,
        },
      }),
      prisma.campaignMetric.groupBy({
        by: ["currency"],
        where: {
          date: { gte: period.startDate, lte: period.endDate },
          client: { agencyId },
          currency: { not: null },
        },
      }),
      prisma.campaignMetric.groupBy({
        by: ["platform"],
        where: {
          date: { gte: period.startDate, lte: period.endDate },
          client: { agencyId },
        },
        _sum: {
          spend: true,
          impressions: true,
          clicks: true,
          conversions: true,
          conversionValue: true,
        },
        _count: {
          conversionValue: true,
        },
      }),
      prisma.campaignMetric.groupBy({
        by: ["platform"],
        where: {
          date: { gte: period.startDate, lte: period.endDate },
          client: { agencyId },
          conversionValue: { not: null },
        },
        _sum: {
          spend: true,
          conversionValue: true,
        },
      }),
      prisma.campaignMetric.aggregate({
        where: {
          date: { gte: period.previousStartDate, lte: period.previousEndDate },
          client: { agencyId },
        },
        _sum: {
          spend: true,
        },
      }),
      prisma.campaignMetric.findFirst({
        where: { client: { agencyId } },
        orderBy: { syncedAt: "desc" },
        select: { syncedAt: true },
      }),
      prisma.metaAccount.findMany({
        where: { client: { agencyId } },
        select: { lastSyncAt: true, lastSyncStatus: true },
      }),
      prisma.googleAccount.findMany({
        where: { client: { agencyId } },
        select: { lastSyncAt: true, lastSyncStatus: true },
      }),
      prisma.adAccountLink.findMany({
        where: { agencyId },
        select: { status: true, lastSyncAt: true, lastSyncStatus: true },
      }),
    ]);

    const nowMs = Date.now();
    const FAILED_STATUSES = new Set(["FAILED", "ACCESS_DENIED", "RECONNECT_REQUIRED"]);
    const allAccounts: Array<{
      status?: string | null;
      lastSyncAt: Date | null;
      lastSyncStatus: string | null;
    }> = [...metaAccounts, ...googleAccounts, ...adAccountLinks];
    let staleAccountCount = 0;
    let failedAccountCount = 0;
    let latestAccountSyncMs = latestMetric?.syncedAt ? latestMetric.syncedAt.getTime() : 0;

    for (const acc of allAccounts) {
      if (
        acc.lastSyncStatus === "FAILED" ||
        (acc.status ? FAILED_STATUSES.has(acc.status) : false)
      ) {
        failedAccountCount += 1;
      }
      if (!acc.lastSyncAt || nowMs - acc.lastSyncAt.getTime() > STALE_THRESHOLD_MS) {
        staleAccountCount += 1;
      }
      if (acc.lastSyncAt && acc.lastSyncAt.getTime() > latestAccountSyncMs) {
        latestAccountSyncMs = acc.lastSyncAt.getTime();
      }
    }

    const currencies = currencyGroups
      .map((g) => g.currency)
      .filter((c): c is string => Boolean(c));
    const mixedCurrencies = currencies.length > 1;

    const spend = Number(current._sum.spend ?? 0);
    const impressions = Number(current._sum.impressions ?? 0);
    const clicks = Number(current._sum.clicks ?? 0);
    const conversions = Number(current._sum.conversions ?? 0);
    const hasConversionValue = current._count.conversionValue > 0;
    const conversionValue = hasConversionValue ? Number(current._sum.conversionValue ?? 0) : null;
    const revenueTrackedSpend = Number(revenueTracked._sum.spend ?? 0);
    const roasCoveragePct =
      spend > 0 && hasConversionValue ? Math.min(100, (revenueTrackedSpend / spend) * 100) : null;
    const ctr = impressions > 0 ? (clicks / impressions) * 100 : 0;

    const platformRevenueMap = new Map(
      platformRevenueTracked.map((row) => [
        row.platform,
        {
          spend: Number(row._sum.spend ?? 0),
          value: Number(row._sum.conversionValue ?? 0),
        },
      ])
    );

    const byPlatform: PlatformBreakdown[] = platformGroups.map((group) => {
      const pSpend = Number(group._sum.spend ?? 0);
      const pConversions = Number(group._sum.conversions ?? 0);
      const pValue =
        group._count.conversionValue > 0 ? Number(group._sum.conversionValue ?? 0) : null;
      const tracked = platformRevenueMap.get(group.platform);
      const pRoas =
        !mixedCurrencies && pValue !== null && tracked && tracked.spend > 0
          ? calculateRoas(tracked.spend, tracked.value)
          : null;

      return {
        platform: group.platform,
        spend: pSpend,
        impressions: Number(group._sum.impressions ?? 0),
        clicks: Number(group._sum.clicks ?? 0),
        conversions: pConversions,
        conversionValue: pValue,
        roas: pRoas,
        cpa: calculateCpa(pSpend, pConversions),
      };
    });

    const overallRoas =
      !mixedCurrencies && conversionValue !== null && revenueTrackedSpend > 0
        ? calculateRoas(revenueTrackedSpend, conversionValue)
        : null;

    return {
      spend,
      impressions,
      clicks,
      conversions,
      conversionValue,
      ctr,
      roas: overallRoas,
      roasCoveragePct,
      mixedCurrencies,
      currencies,
      cpa: calculateCpa(spend, conversions),
      spendChangePct: percentChange(spend, Number(previous._sum.spend ?? 0)),
      byPlatform,
      attributionNotice: mixedCurrencies
        ? `${ATTRIBUTION_NOTICE} Multiple currencies (${currencies.join(", ")}) detected; blended ROAS is withheld.`
        : ATTRIBUTION_NOTICE,
      freshness: {
        lastSyncedAt: latestAccountSyncMs > 0 ? new Date(latestAccountSyncMs).toISOString() : null,
        staleAccountCount,
        failedAccountCount,
        period: { since: period.since, until: period.until, timezone: period.timezone },
      },
    };
  }

  static async getTopCampaigns(
    agencyId: string,
    days = 7,
    limit = 5,
    options?: { includeToday?: boolean }
  ) {
    const timezone = await getAgencyTimezone(agencyId);
    const period = getCompleteAccountLocalPeriod(days, timezone, {
      includeToday: options?.includeToday,
    });

    const rows = await prisma.campaignMetric.groupBy({
      by: ["platform", "campaignId"],
      where: {
        date: { gte: period.startDate, lte: period.endDate },
        client: { agencyId },
      },
      _sum: {
        spend: true,
        impressions: true,
        clicks: true,
        conversions: true,
        conversionValue: true,
      },
      _count: {
        conversionValue: true,
      },
      orderBy: {
        _sum: {
          spend: "desc",
        },
      },
      take: limit,
    });

    return rows.map((row) => {
      const spend = Number(row._sum.spend ?? 0);
      const conversions = Number(row._sum.conversions ?? 0);
      const conversionValue =
        row._count.conversionValue > 0 ? Number(row._sum.conversionValue ?? 0) : null;

      return {
        platform: row.platform,
        campaignId: row.campaignId,
        spend,
        impressions: Number(row._sum.impressions ?? 0),
        clicks: Number(row._sum.clicks ?? 0),
        conversions,
        conversionValue,
        roas: calculateRoas(spend, conversionValue),
        cpa: calculateCpa(spend, conversions),
      };
    }) as CampaignSummary[];
  }

  static async getSpendTrend(
    agencyId: string,
    days = 7,
    platform?: "META" | "GOOGLE",
    options?: { includeToday?: boolean }
  ) {
    const timezone = await getAgencyTimezone(agencyId);
    const period = getCompleteAccountLocalPeriod(days, timezone, {
      includeToday: options?.includeToday,
    });

    const metrics = await prisma.campaignMetric.findMany({
      where: {
        date: { gte: period.startDate, lte: period.endDate },
        client: { agencyId },
        ...(platform ? { platform } : {}),
      },
      select: { date: true, spend: true },
      orderBy: { date: "asc" },
    });

    const totals = new Map<string, number>();
    for (const metric of metrics) {
      const key = metric.date.toISOString().slice(0, 10);
      const current = totals.get(key) ?? 0;
      totals.set(key, current + Number(metric.spend ?? 0));
    }

    return Array.from(totals.entries()).map(([date, spend]) => ({
      date,
      spend,
    }));
  }

  static async getPlatformSpendTrend(
    agencyId: string,
    days = 14,
    options?: { includeToday?: boolean }
  ) {
    const timezone = await getAgencyTimezone(agencyId);
    const period = getCompleteAccountLocalPeriod(days, timezone, {
      includeToday: options?.includeToday,
    });

    const metrics = await prisma.campaignMetric.findMany({
      where: {
        date: { gte: period.startDate, lte: period.endDate },
        client: { agencyId },
      },
      select: { date: true, platform: true, spend: true },
      orderBy: { date: "asc" },
    });

    const byDate = new Map<string, { date: string; google: number; meta: number }>();
    for (const metric of metrics) {
      const key = metric.date.toISOString().slice(0, 10);
      const entry = byDate.get(key) ?? { date: key, google: 0, meta: 0 };
      const spend = Number(metric.spend ?? 0);
      if (metric.platform === "GOOGLE") {
        entry.google += spend;
      } else {
        entry.meta += spend;
      }
      byDate.set(key, entry);
    }

    return Array.from(byDate.values());
  }
}
