#!/usr/bin/env tsx
/**
 * Versioned incremental + schema-aware baselined migration runner for Turso / libSQL.
 *
 * - Tracks applied migrations from `prisma/migrations/<name>/migration.sql` inside `_turso_migrations`
 *   with SHA-256 checksums.
 * - Detects pre-existing databases that predate `_turso_migrations` and safely baselines historical
 *   migrations whose tables/columns are already present—preventing destructive historical
 *   rebuilds (such as `20260108162310_add_invitations_and_pricing_tier`'s `DROP TABLE "PricingPlan"`).
 * - Verifies checksums of previously applied migrations and exits non-zero on any failure.
 */

import { createHash } from "node:crypto";
import { createClient, type Client as LibSqlClient } from "@libsql/client";
import * as dotenv from "dotenv";
import * as path from "path";
import * as fs from "fs";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

export function splitSqlStatements(sql: string): string[] {
  const lines = sql.split(/\r?\n/);
  const statements: string[] = [];
  let current = "";

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("--") || trimmed === "") continue;
    current += line + "\n";
    if (trimmed.endsWith(";")) {
      statements.push(current.trim());
      current = "";
    }
  }
  if (current.trim()) {
    statements.push(current.trim());
  }
  return statements;
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Schema probes used to safely baseline an existing database that has no `_turso_migrations` history yet.
 */
const MIGRATION_BASELINE_PROBES: Record<
  string,
  { requiredTables: string[]; requiredColumns?: Array<{ table: string; column: string }> }
> = {
  "0001_init": {
    requiredTables: ["User", "Agency", "Client", "CampaignMetric", "PricingPlan"],
  },
  "20260108162310_add_invitations_and_pricing_tier": {
    requiredTables: ["Invitation", "PricingPlan"],
    requiredColumns: [{ table: "PricingPlan", column: "tier" }],
  },
  "20261215120000_add_oauth_attempts_and_metric_fields": {
    requiredTables: ["OAuthAttempt"],
    requiredColumns: [{ table: "CampaignMetric", column: "conversionValue" }],
  },
  "20261215133000_add_sync_freshness_import_source_and_contact": {
    requiredTables: ["ContactInquiry"],
    requiredColumns: [
      { table: "CampaignMetric", column: "sourceType" },
      { table: "CampaignMetric", column: "syncedAt" },
    ],
  },
  "20261215141000_add_tier3a_core_models": {
    requiredTables: ["ProviderAuthorization", "AdAccountLink", "ReportDelivery", "UsageEvent"],
  },
  "20261215143000_add_tier3b_jobs_audit_copy_research": {
    requiredTables: ["BackgroundJob", "AuditLog", "BrandVoiceProfile", "AdCopyDraft", "ResearchBrief"],
  },
  "20261215153000_add_tier4_keywords_and_mcp": {
    requiredTables: [
      "KeywordImportBatch",
      "KeywordCluster",
      "KeywordIdea",
      "McpApiToken",
      "McpOAuthCode",
      "McpConnection",
      "McpClientBinding",
      "ProviderRateSlot",
    ],
    requiredColumns: [
      { table: "BackgroundJob", column: "leaseToken" },
      { table: "UsageEvent", column: "operationId" },
    ],
  },
};

async function isMigrationAlreadySatisfiedBySchema(
  client: LibSqlClient,
  dirName: string
): Promise<boolean> {
  const probe = MIGRATION_BASELINE_PROBES[dirName];
  if (!probe) return false;

  const tablesRes = await client.execute(`SELECT name FROM sqlite_master WHERE type = 'table'`);
  const existingTables = new Set(tablesRes.rows.map((r) => String(r.name ?? "")));

  for (const tbl of probe.requiredTables) {
    if (!existingTables.has(tbl)) return false;
  }

  for (const colCheck of probe.requiredColumns ?? []) {
    const info = await client.execute(`PRAGMA table_info("${colCheck.table}")`);
    const cols = new Set(info.rows.map((r) => String(r.name ?? "")));
    if (!cols.has(colCheck.column)) return false;
  }

  return true;
}

export async function applyIncrementalMigrations(
  client: LibSqlClient,
  migrationsRoot = path.resolve(process.cwd(), "prisma", "migrations")
): Promise<{ applied: string[]; baselined: string[]; skipped: string[] }> {
  await client.execute(`
    CREATE TABLE IF NOT EXISTS "_turso_migrations" (
      "name" TEXT NOT NULL PRIMARY KEY,
      "checksum" TEXT NOT NULL DEFAULT '',
      "appliedAt" TEXT NOT NULL
    );
  `);

  // Ensure checksum column exists if upgrading from an older _turso_migrations table
  const migTableInfo = await client.execute(`PRAGMA table_info("_turso_migrations")`);
  const migCols = new Set(migTableInfo.rows.map((r) => String(r.name ?? "")));
  if (!migCols.has("checksum")) {
    await client.execute(
      `ALTER TABLE "_turso_migrations" ADD COLUMN "checksum" TEXT NOT NULL DEFAULT ''`
    );
  }

  const appliedRows = await client.execute(`SELECT "name", "checksum" FROM "_turso_migrations"`);
  const appliedMap = new Map<string, string>();
  for (const row of appliedRows.rows) {
    appliedMap.set(String(row.name ?? ""), String(row.checksum ?? ""));
  }

  const migrationDirs = fs
    .readdirSync(migrationsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(migrationsRoot, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort();

  const applied: string[] = [];
  const baselined: string[] = [];
  const skipped: string[] = [];

  for (const dirName of migrationDirs) {
    const sql = fs.readFileSync(path.join(migrationsRoot, dirName, "migration.sql"), "utf8");
    const checksum = sha256(sql);

    if (appliedMap.has(dirName)) {
      const recordedChecksum = appliedMap.get(dirName) ?? "";
      if (recordedChecksum && recordedChecksum !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${dirName}: expected ${recordedChecksum}, got ${checksum}`
        );
      }
      skipped.push(dirName);
      continue;
    }

    // Schema-aware baselining: if this DB already has all schema artifacts from this migration,
    // record it as applied WITHOUT replaying destructive historical table rebuilds.
    if (await isMigrationAlreadySatisfiedBySchema(client, dirName)) {
      const appliedAt = new Date().toISOString().replace(/Z$/, "+00:00");
      await client.execute({
        sql: `INSERT INTO "_turso_migrations" ("name", "checksum", "appliedAt") VALUES (?, ?, ?)`,
        args: [dirName, checksum, appliedAt],
      });
      baselined.push(dirName);
      continue;
    }

    const statements = splitSqlStatements(sql);
    const hasPragmaForeignKeys = statements.some((s) => /PRAGMA\s+foreign_keys/i.test(s));

    if (hasPragmaForeignKeys) {
      // PRAGMA foreign_keys cannot run inside a SQLite transaction; run statements sequentially and fail fast
      for (const stmt of statements) {
        await client.execute(stmt);
      }
      const appliedAt = new Date().toISOString().replace(/Z$/, "+00:00");
      await client.execute({
        sql: `INSERT INTO "_turso_migrations" ("name", "checksum", "appliedAt") VALUES (?, ?, ?)`,
        args: [dirName, checksum, appliedAt],
      });
    } else {
      // Atomic transaction for standard additive migrations
      const tx = await client.transaction("write");
      try {
        for (const stmt of statements) {
          await tx.execute(stmt);
        }
        const appliedAt = new Date().toISOString().replace(/Z$/, "+00:00");
        await tx.execute({
          sql: `INSERT INTO "_turso_migrations" ("name", "checksum", "appliedAt") VALUES (?, ?, ?)`,
          args: [dirName, checksum, appliedAt],
        });
        await tx.commit();
      } catch (err) {
        await tx.rollback().catch(() => {});
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Migration ${dirName} rolled back due to error: ${msg}`);
      }
    }

    applied.push(dirName);
  }

  return { applied, baselined, skipped };
}

async function runMigration() {
  const tursoUrl = process.env.TURSO_DATABASE_URL;
  const tursoToken = process.env.TURSO_AUTH_TOKEN;

  if (!tursoUrl || !tursoToken) {
    console.error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be set");
    process.exit(1);
  }

  const client = createClient({
    url: tursoUrl,
    authToken: tursoToken,
  });

  try {
    await client.execute("SELECT 1");
    const result = await applyIncrementalMigrations(client);
    console.log(
      `Turso migrations complete: applied=${result.applied.length} (${result.applied.join(", ") || "none"}), baselined=${result.baselined.length}, skipped=${result.skipped.length}`
    );
  } catch (error: unknown) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error("Migration failed:", errorMsg);
    process.exit(1);
  } finally {
    client.close();
  }
}

if (require.main === module) {
  runMigration();
}
