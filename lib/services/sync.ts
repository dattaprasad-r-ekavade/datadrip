import { prisma } from "@/lib/prisma";
import { CredentialService } from "@/lib/services/credentials";
import { ProviderAuthService } from "@/lib/services/provider-auth";
import { getCompleteAccountLocalPeriod } from "@/lib/date/periods";
import { isRetryableError, ProviderApiError } from "@/lib/integrations/errors";
import {
  fetchMetaInsights,
  parseMetaConversionActionTypes,
} from "@/lib/integrations/meta";
import { fetchGoogleCampaignMetrics } from "@/lib/integrations/google-ads";

export interface SyncOptions {
  days?: number;
  since?: string;
  until?: string;
  includeToday?: boolean;
}

export interface SyncSummary {
  clientId: string;
  syncedAt: string;
  range: { since: string; until: string };
  meta: { synced: number; attempted: boolean; success: boolean; status?: string; error?: string };
  google: { synced: number; attempted: boolean; success: boolean; status?: string; error?: string };
}

const DEFAULT_INITIAL_BACKFILL_DAYS = 30;
const DEFAULT_INCREMENTAL_DAYS = 7;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const computeRowRoas = (spend: number, conversionValue: number | null): number | null => {
  if (conversionValue === null || spend <= 0) {
    return null;
  }
  return conversionValue / spend;
};

const computeRowCpa = (spend: number, conversions: number): number | null => {
  if (conversions <= 0) {
    return null;
  }
  return spend / conversions;
};

/**
 * Retries ONLY transient (429 / 5xx / network) errors with backoff.
 * Fails fast on 401/403 authentication or permission errors.
 */
async function withTransientRetry<T>(
  fn: () => Promise<T>,
  retries = 2,
  baseDelayMs = 300
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isRetryableError(error) || attempt === retries) {
        break;
      }
      await sleep(baseDelayMs * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Retry operation failed");
}

function mapErrorToSyncStatus(error: unknown): string {
  if (error instanceof ProviderApiError) {
    if (error.kind === "AUTH_REQUIRED") return "RECONNECT_REQUIRED";
    if (error.kind === "ACCESS_DENIED") return "ACCESS_DENIED";
  }
  return "FAILED";
}

export class SyncService {
  static async syncClient(clientId: string, options?: SyncOptions): Promise<SyncSummary> {
    const credentials = await CredentialService.getClientSyncCredentials(clientId);

    if (!credentials) {
      throw new Error("Client not found");
    }

    const activeLinks = await prisma.adAccountLink.findMany({
      where: { clientId, status: { not: "DISCONNECTED" } },
      include: { authorization: true },
    });

    const syncedAt = new Date();
    let metaSynced = 0;
    let googleSynced = 0;
    let metaError: string | undefined;
    let googleError: string | undefined;
    let metaStatus: string | undefined;
    let googleStatus: string | undefined;

    const metaLinks = activeLinks.filter((l) => l.provider === "META");
    const googleLinks = activeLinks.filter((l) => l.provider === "GOOGLE");

    const hasLegacyMeta = Boolean(
      metaLinks.length === 0 &&
        credentials.metaAccount?.accessToken &&
        credentials.metaAccount?.accountId
    );
    const hasLegacyGoogle = Boolean(
      googleLinks.length === 0 &&
        credentials.googleAccount?.accessToken &&
        credentials.googleAccount?.customerId
    );

    const metaAttempted = metaLinks.length > 0 || hasLegacyMeta;
    const googleAttempted = googleLinks.length > 0 || hasLegacyGoogle;

    const defaultPeriod = getCompleteAccountLocalPeriod(
      options?.days ?? DEFAULT_INCREMENTAL_DAYS,
      credentials.agencyTimezone,
      {
        includeToday: options?.includeToday,
        since: options?.since,
        until: options?.until,
      }
    );

    // 1. Sync Meta via AdAccountLink(s) if configured
    for (const link of metaLinks) {
      const metaDays =
        options?.days ?? (link.lastSyncAt ? DEFAULT_INCREMENTAL_DAYS : DEFAULT_INITIAL_BACKFILL_DAYS);
      const period = getCompleteAccountLocalPeriod(
        metaDays,
        link.timezone ?? credentials.agencyTimezone,
        { includeToday: options?.includeToday, since: options?.since, until: options?.until }
      );
      try {
        const rows = await withTransientRetry(() =>
          fetchMetaInsights(link.authorization.accessToken, link.externalAccountId, {
            since: period.since,
            until: period.until,
          })
        );
        for (const row of rows) {
          await prisma.campaignMetric.upsert({
            where: {
              clientId_platform_campaignId_date: {
                clientId,
                platform: "META",
                campaignId: row.campaignId,
                date: row.date,
              },
            },
            update: {
              campaignName: row.campaignName,
              spend: row.spend,
              impressions: row.impressions,
              clicks: row.clicks,
              conversions: row.conversions,
              conversionValue: row.conversionValue,
              currency: link.currency ?? undefined,
              sourceType: "API_SYNC",
              syncedAt,
              roas: computeRowRoas(row.spend, row.conversionValue),
              cpa: computeRowCpa(row.spend, row.conversions),
            },
            create: {
              clientId,
              platform: "META",
              campaignId: row.campaignId,
              campaignName: row.campaignName,
              date: row.date,
              spend: row.spend,
              impressions: row.impressions,
              clicks: row.clicks,
              conversions: row.conversions,
              conversionValue: row.conversionValue,
              currency: link.currency ?? undefined,
              sourceType: "API_SYNC",
              syncedAt,
              roas: computeRowRoas(row.spend, row.conversionValue),
              cpa: computeRowCpa(row.spend, row.conversions),
            },
          });
        }
        metaSynced += rows.length;
        metaStatus = "SUCCESS";
        await prisma.adAccountLink.update({
          where: { id: link.id },
          data: { status: "CONNECTED", lastSyncAt: syncedAt, lastSyncStatus: "SUCCESS", lastSyncError: null },
        });
      } catch (error) {
        metaStatus = mapErrorToSyncStatus(error);
        metaError = error instanceof Error ? error.message : "Meta sync failed";
        await prisma.adAccountLink.update({
          where: { id: link.id },
          data: {
            status: metaStatus === "FAILED" ? link.status : metaStatus,
            lastSyncStatus: metaStatus,
            lastSyncError: metaError.slice(0, 500),
          },
        });
      }
    }

    // 2. Fallback: legacy MetaAccount
    if (hasLegacyMeta) {
      const metaDays =
        options?.days ??
        (credentials.metaAccount!.lastSyncAt
          ? DEFAULT_INCREMENTAL_DAYS
          : DEFAULT_INITIAL_BACKFILL_DAYS);
      const metaPeriod = getCompleteAccountLocalPeriod(
        metaDays,
        credentials.metaAccount!.timezone ?? credentials.agencyTimezone,
        { includeToday: options?.includeToday, since: options?.since, until: options?.until }
      );

      try {
        const conversionActionTypes = parseMetaConversionActionTypes(
          credentials.metaAccount!.conversionActionTypes
        );
        const rows = await withTransientRetry(() =>
          fetchMetaInsights(
            credentials.metaAccount!.accessToken,
            credentials.metaAccount!.accountId,
            { conversionActionTypes, since: metaPeriod.since, until: metaPeriod.until }
          )
        );

        for (const row of rows) {
          await prisma.campaignMetric.upsert({
            where: {
              clientId_platform_campaignId_date: {
                clientId,
                platform: "META",
                campaignId: row.campaignId,
                date: row.date,
              },
            },
            update: {
              campaignName: row.campaignName,
              spend: row.spend,
              impressions: row.impressions,
              clicks: row.clicks,
              conversions: row.conversions,
              conversionValue: row.conversionValue,
              sourceType: "API_SYNC",
              syncedAt,
              roas: computeRowRoas(row.spend, row.conversionValue),
              cpa: computeRowCpa(row.spend, row.conversions),
            },
            create: {
              clientId,
              platform: "META",
              campaignId: row.campaignId,
              campaignName: row.campaignName,
              date: row.date,
              spend: row.spend,
              impressions: row.impressions,
              clicks: row.clicks,
              conversions: row.conversions,
              conversionValue: row.conversionValue,
              sourceType: "API_SYNC",
              syncedAt,
              roas: computeRowRoas(row.spend, row.conversionValue),
              cpa: computeRowCpa(row.spend, row.conversions),
            },
          });
        }

        metaSynced = rows.length;
        metaStatus = "SUCCESS";
        await prisma.metaAccount.update({
          where: { id: credentials.metaAccount!.id },
          data: { lastSyncAt: syncedAt, lastSyncStatus: "SUCCESS", lastSyncError: null },
        });
      } catch (error) {
        metaStatus = mapErrorToSyncStatus(error);
        metaError = error instanceof Error ? error.message : "Meta sync failed";
        await prisma.metaAccount.update({
          where: { id: credentials.metaAccount!.id },
          data: { lastSyncStatus: metaStatus, lastSyncError: metaError.slice(0, 500) },
        });
      }
    }

    // 3. Sync Google via AdAccountLink(s) with on-demand token refresh + 401 single-retry refresh
    for (const link of googleLinks) {
      const googleDays =
        options?.days ?? (link.lastSyncAt ? DEFAULT_INCREMENTAL_DAYS : DEFAULT_INITIAL_BACKFILL_DAYS);
      const period = getCompleteAccountLocalPeriod(
        googleDays,
        link.timezone ?? credentials.agencyTimezone,
        { includeToday: options?.includeToday, since: options?.since, until: options?.until }
      );

      try {
        let token = await ProviderAuthService.ensureValidGoogleToken(link.authorizationId);
        let rows;
        try {
          rows = await withTransientRetry(() =>
            fetchGoogleCampaignMetrics(token, link.externalAccountId, {
              loginCustomerId: link.loginCustomerId ?? undefined,
              since: period.since,
              until: period.until,
            })
          );
        } catch (err) {
          if (err instanceof ProviderApiError && err.kind === "AUTH_REQUIRED") {
            token = await ProviderAuthService.ensureValidGoogleToken(link.authorizationId, {
              forceRefresh: true,
            });
            rows = await withTransientRetry(() =>
              fetchGoogleCampaignMetrics(token, link.externalAccountId, {
                loginCustomerId: link.loginCustomerId ?? undefined,
                since: period.since,
                until: period.until,
              })
            );
          } else {
            throw err;
          }
        }

        for (const row of rows) {
          await prisma.campaignMetric.upsert({
            where: {
              clientId_platform_campaignId_date: {
                clientId,
                platform: "GOOGLE",
                campaignId: row.campaignId,
                date: row.date,
              },
            },
            update: {
              campaignName: row.campaignName,
              spend: row.spend,
              impressions: row.impressions,
              clicks: row.clicks,
              conversions: row.conversions,
              conversionValue: row.conversionValue,
              currency: link.currency ?? undefined,
              sourceType: "API_SYNC",
              syncedAt,
              roas: computeRowRoas(row.spend, row.conversionValue),
              cpa: computeRowCpa(row.spend, row.conversions),
            },
            create: {
              clientId,
              platform: "GOOGLE",
              campaignId: row.campaignId,
              campaignName: row.campaignName,
              date: row.date,
              spend: row.spend,
              impressions: row.impressions,
              clicks: row.clicks,
              conversions: row.conversions,
              conversionValue: row.conversionValue,
              currency: link.currency ?? undefined,
              sourceType: "API_SYNC",
              syncedAt,
              roas: computeRowRoas(row.spend, row.conversionValue),
              cpa: computeRowCpa(row.spend, row.conversions),
            },
          });
        }
        googleSynced += rows.length;
        googleStatus = "SUCCESS";
        await prisma.adAccountLink.update({
          where: { id: link.id },
          data: { status: "CONNECTED", lastSyncAt: syncedAt, lastSyncStatus: "SUCCESS", lastSyncError: null },
        });
      } catch (error) {
        googleStatus = mapErrorToSyncStatus(error);
        googleError = error instanceof Error ? error.message : "Google sync failed";
        await prisma.adAccountLink.update({
          where: { id: link.id },
          data: {
            status: googleStatus === "FAILED" ? link.status : googleStatus,
            lastSyncStatus: googleStatus,
            lastSyncError: googleError.slice(0, 500),
          },
        });
      }
    }

    // 4. Fallback: legacy GoogleAccount with on-demand token refresh + 401 single-retry refresh
    if (hasLegacyGoogle) {
      const googleDays =
        options?.days ??
        (credentials.googleAccount!.lastSyncAt
          ? DEFAULT_INCREMENTAL_DAYS
          : DEFAULT_INITIAL_BACKFILL_DAYS);
      const googlePeriod = getCompleteAccountLocalPeriod(
        googleDays,
        credentials.googleAccount!.timezone ?? credentials.agencyTimezone,
        { includeToday: options?.includeToday, since: options?.since, until: options?.until }
      );

      try {
        let token = await ProviderAuthService.ensureValidLegacyGoogleAccountToken(
          credentials.googleAccount!.id
        );
        let rows;
        try {
          rows = await withTransientRetry(() =>
            fetchGoogleCampaignMetrics(token, credentials.googleAccount!.customerId, {
              since: googlePeriod.since,
              until: googlePeriod.until,
            })
          );
        } catch (err) {
          if (err instanceof ProviderApiError && err.kind === "AUTH_REQUIRED") {
            token = await ProviderAuthService.ensureValidLegacyGoogleAccountToken(
              credentials.googleAccount!.id,
              { forceRefresh: true }
            );
            rows = await withTransientRetry(() =>
              fetchGoogleCampaignMetrics(token, credentials.googleAccount!.customerId, {
                since: googlePeriod.since,
                until: googlePeriod.until,
              })
            );
          } else {
            throw err;
          }
        }

        for (const row of rows) {
          await prisma.campaignMetric.upsert({
            where: {
              clientId_platform_campaignId_date: {
                clientId,
                platform: "GOOGLE",
                campaignId: row.campaignId,
                date: row.date,
              },
            },
            update: {
              campaignName: row.campaignName,
              spend: row.spend,
              impressions: row.impressions,
              clicks: row.clicks,
              conversions: row.conversions,
              conversionValue: row.conversionValue,
              sourceType: "API_SYNC",
              syncedAt,
              roas: computeRowRoas(row.spend, row.conversionValue),
              cpa: computeRowCpa(row.spend, row.conversions),
            },
            create: {
              clientId,
              platform: "GOOGLE",
              campaignId: row.campaignId,
              campaignName: row.campaignName,
              date: row.date,
              spend: row.spend,
              impressions: row.impressions,
              clicks: row.clicks,
              conversions: row.conversions,
              conversionValue: row.conversionValue,
              sourceType: "API_SYNC",
              syncedAt,
              roas: computeRowRoas(row.spend, row.conversionValue),
              cpa: computeRowCpa(row.spend, row.conversions),
            },
          });
        }

        googleSynced = rows.length;
        googleStatus = "SUCCESS";
        await prisma.googleAccount.update({
          where: { id: credentials.googleAccount!.id },
          data: { lastSyncAt: syncedAt, lastSyncStatus: "SUCCESS", lastSyncError: null },
        });
      } catch (error) {
        googleStatus = mapErrorToSyncStatus(error);
        googleError = error instanceof Error ? error.message : "Google sync failed";
        await prisma.googleAccount.update({
          where: { id: credentials.googleAccount!.id },
          data: { lastSyncStatus: googleStatus, lastSyncError: googleError.slice(0, 500) },
        });
      }
    }

    return {
      clientId,
      syncedAt: syncedAt.toISOString(),
      range: { since: defaultPeriod.since, until: defaultPeriod.until },
      meta: {
        synced: metaSynced,
        attempted: metaAttempted,
        success: metaAttempted ? !metaError : true,
        status: metaStatus,
        error: metaError,
      },
      google: {
        synced: googleSynced,
        attempted: googleAttempted,
        success: googleAttempted ? !googleError : true,
        status: googleStatus,
        error: googleError,
      },
    };
  }
}
