#!/usr/bin/env tsx
/**
 * Normalizes Unix-millisecond integer timestamps (written by native SQLite Prisma)
 * AND legacy `Z`-suffixed UTC ISO strings into the exact `+00:00` ISO-8601 UTC text format
 * written and queried by `@prisma/adapter-libsql` (e.g., `2026-12-15T00:00:00.000+00:00`).
 *
 * Idempotent and safe to run multiple times across partial or complete schemas.
 */

import { createClient, type Client as LibSqlClient } from "@libsql/client";

export const TIMESTAMP_COLUMNS: Array<{ table: string; column: string }> = [
  { table: "User", column: "createdAt" },
  { table: "User", column: "updatedAt" },
  { table: "Agency", column: "createdAt" },
  { table: "Agency", column: "updatedAt" },
  { table: "Client", column: "createdAt" },
  { table: "Client", column: "updatedAt" },
  { table: "MetaAccount", column: "tokenExpiry" },
  { table: "MetaAccount", column: "lastSyncAt" },
  { table: "MetaAccount", column: "createdAt" },
  { table: "MetaAccount", column: "updatedAt" },
  { table: "GoogleAccount", column: "tokenExpiry" },
  { table: "GoogleAccount", column: "lastSyncAt" },
  { table: "GoogleAccount", column: "createdAt" },
  { table: "GoogleAccount", column: "updatedAt" },
  { table: "CampaignMetric", column: "date" },
  { table: "CampaignMetric", column: "syncedAt" },
  { table: "CampaignMetric", column: "createdAt" },
  { table: "Report", column: "periodStart" },
  { table: "Report", column: "periodEnd" },
  { table: "Report", column: "approvedAt" },
  { table: "Report", column: "sentAt" },
  { table: "Report", column: "createdAt" },
  { table: "Insight", column: "createdAt" },
  { table: "Insight", column: "resolvedAt" },
  { table: "AIProvider", column: "createdAt" },
  { table: "AIProvider", column: "updatedAt" },
  { table: "PricingPlan", column: "createdAt" },
  { table: "PricingPlan", column: "updatedAt" },
  { table: "SystemConfig", column: "updatedAt" },
  { table: "Invitation", column: "expiresAt" },
  { table: "Invitation", column: "acceptedAt" },
  { table: "Invitation", column: "createdAt" },
  { table: "Session", column: "expires" },
  { table: "VerificationToken", column: "expires" },
  { table: "OAuthAttempt", column: "expiresAt" },
  { table: "OAuthAttempt", column: "consumedAt" },
  { table: "OAuthAttempt", column: "createdAt" },
  { table: "ContactInquiry", column: "createdAt" },
  { table: "ProviderAuthorization", column: "accessTokenExpiresAt" },
  { table: "ProviderAuthorization", column: "dataAccessExpiresAt" },
  { table: "ProviderAuthorization", column: "lastValidatedAt" },
  { table: "ProviderAuthorization", column: "createdAt" },
  { table: "ProviderAuthorization", column: "updatedAt" },
  { table: "AdAccountLink", column: "lastSyncAt" },
  { table: "AdAccountLink", column: "createdAt" },
  { table: "AdAccountLink", column: "updatedAt" },
  { table: "ReportDelivery", column: "sentAt" },
  { table: "ReportDelivery", column: "createdAt" },
  { table: "ReportDelivery", column: "updatedAt" },
  { table: "UsageEvent", column: "createdAt" },
  { table: "QuotaOverride", column: "updatedAt" },
  { table: "ResponseCache", column: "expiresAt" },
  { table: "ResponseCache", column: "createdAt" },
  { table: "BillingInvoice", column: "issuedAt" },
  { table: "BillingInvoice", column: "paidAt" },
  { table: "BillingInvoice", column: "createdAt" },
  { table: "BackgroundJob", column: "runAfter" },
  { table: "BackgroundJob", column: "startedAt" },
  { table: "BackgroundJob", column: "completedAt" },
  { table: "BackgroundJob", column: "createdAt" },
  { table: "BackgroundJob", column: "updatedAt" },
  { table: "AuditLog", column: "createdAt" },
  { table: "BrandVoiceProfile", column: "createdAt" },
  { table: "BrandVoiceProfile", column: "updatedAt" },
  { table: "AdCopyDraft", column: "approvedAt" },
  { table: "AdCopyDraft", column: "exportedAt" },
  { table: "AdCopyDraft", column: "createdAt" },
  { table: "AdCopyDraft", column: "updatedAt" },
  { table: "ResearchBrief", column: "createdAt" },
  { table: "ResearchBrief", column: "updatedAt" },
  { table: "ResearchSource", column: "retrievedAt" },
  { table: "KeywordImportBatch", column: "dateStart" },
  { table: "KeywordImportBatch", column: "dateEnd" },
  { table: "KeywordImportBatch", column: "retrievedAt" },
  { table: "KeywordImportBatch", column: "createdAt" },
  { table: "KeywordCluster", column: "createdAt" },
  { table: "KeywordCluster", column: "updatedAt" },
  { table: "KeywordIdea", column: "createdAt" },
  { table: "KeywordIdea", column: "updatedAt" },
  { table: "McpApiToken", column: "expiresAt" },
  { table: "McpApiToken", column: "revokedAt" },
  { table: "McpApiToken", column: "lastUsedAt" },
  { table: "McpApiToken", column: "createdAt" },
  { table: "McpOAuthCode", column: "expiresAt" },
  { table: "McpOAuthCode", column: "consumedAt" },
  { table: "McpOAuthCode", column: "createdAt" },
  { table: "McpConnection", column: "lastCheckedAt" },
  { table: "McpConnection", column: "createdAt" },
  { table: "McpConnection", column: "updatedAt" },
  { table: "McpClientBinding", column: "createdAt" },
  { table: "ProviderRateSlot", column: "nextAvailableAt" },
  { table: "ProviderRateSlot", column: "updatedAt" },
];

export async function normalizeLibSqlTimestamps(client: LibSqlClient): Promise<number> {
  const existingTablesResult = await client.execute(
    `SELECT name FROM sqlite_master WHERE type = 'table'`
  );
  const existingTables = new Set(
    existingTablesResult.rows.map((row) => String(row.name ?? ""))
  );

  const tableColumnsCache = new Map<string, Set<string>>();
  const getTableColumns = async (table: string): Promise<Set<string>> => {
    const cached = tableColumnsCache.get(table);
    if (cached) return cached;
    const info = await client.execute(`PRAGMA table_info("${table}")`);
    const cols = new Set(info.rows.map((row) => String(row.name ?? "")));
    tableColumnsCache.set(table, cols);
    return cols;
  };

  let totalUpdated = 0;

  for (const { table, column } of TIMESTAMP_COLUMNS) {
    if (!existingTables.has(table)) continue;
    const cols = await getTableColumns(table);
    if (!cols.has(column)) continue;

    // 1. Convert Unix-ms integer values to `+00:00` ISO-8601 UTC strings
    const intResult = await client.execute(`
      UPDATE "${table}"
      SET "${column}" = strftime('%Y-%m-%dT%H:%M:%f+00:00', "${column}" / 1000.0, 'unixepoch')
      WHERE typeof("${column}") = 'integer'
    `);
    totalUpdated += Number(intResult.rowsAffected ?? 0);

    // 2. Convert legacy `Z`-suffixed ISO strings to `+00:00` so @prisma/adapter-libsql equality matches
    const zResult = await client.execute(`
      UPDATE "${table}"
      SET "${column}" = substr("${column}", 1, length("${column}") - 1) || '+00:00'
      WHERE typeof("${column}") = 'text' AND "${column}" LIKE '____-__-__T%Z'
    `);
    totalUpdated += Number(zResult.rowsAffected ?? 0);

    // 3. Convert SQLite CURRENT_TIMESTAMP space-separated strings (`YYYY-MM-DD HH:MM:SS`) to `+00:00`
    const sqlTsResult = await client.execute(`
      UPDATE "${table}"
      SET "${column}" = replace("${column}", ' ', 'T') || '.000+00:00'
      WHERE typeof("${column}") = 'text'
        AND "${column}" LIKE '____-__-__ __:__:__'
    `);
    totalUpdated += Number(sqlTsResult.rowsAffected ?? 0);
  }

  return totalUpdated;
}

async function main() {
  const url = process.env.TURSO_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error("Set TURSO_DATABASE_URL or DATABASE_URL before running normalization.");
    process.exit(1);
  }

  const client = createClient({
    url,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });

  try {
    const updated = await normalizeLibSqlTimestamps(client);
    console.log(
      `Normalized ${updated} timestamp values to @prisma/adapter-libsql (+00:00) UTC format.`
    );
  } finally {
    client.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(
      "Timestamp normalization failed:",
      error instanceof Error ? error.message : String(error)
    );
    process.exit(1);
  });
}
