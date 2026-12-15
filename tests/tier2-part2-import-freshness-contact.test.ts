import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import test, { after, before } from "node:test";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-tier2-p2-"));
const dbPath = path.join(tmpDir, "test.db");

process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, "/")}`;
process.env.NEXTAUTH_SECRET = "test-nextauth-secret-32-chars-minimum";
process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-32-chars-min";
process.env.CRON_SECRET = "super-secret-cron-token-for-tests";
delete process.env.TURSO_DATABASE_URL;

execSync("npx prisma db push --skip-generate --accept-data-loss", {
  cwd: process.cwd(),
  env: { ...process.env },
  stdio: "pipe",
});

let prismaModule: typeof import("@/lib/prisma");
let periodsModule: typeof import("@/lib/date/periods");
let importModule: typeof import("@/lib/services/import-metrics");
let analyticsModule: typeof import("@/lib/services/analytics");
let rateLimitModule: typeof import("@/lib/security/rate-limit");

before(async () => {
  await import("@/lib/env");
  prismaModule = await import("@/lib/prisma");
  periodsModule = await import("@/lib/date/periods");
  importModule = await import("@/lib/services/import-metrics");
  analyticsModule = await import("@/lib/services/analytics");
  rateLimitModule = await import("@/lib/security/rate-limit");
});

after(async () => {
  await prismaModule?.prisma.$disconnect();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may briefly retain SQLite handle
  }
});

test("P1.1.3 getCompleteAccountLocalPeriod excludes incomplete today by default and aligns previous period", () => {
  // 2026-12-15 10:00 UTC is 2026-12-15 15:30 IST
  const fixedNow = new Date("2026-12-15T10:00:00.000Z");
  const period = periodsModule.getCompleteAccountLocalPeriod(7, "Asia/Kolkata", { now: fixedNow });

  assert.equal(period.until, "2026-12-14");
  assert.equal(period.since, "2026-12-08");
  assert.equal(period.previousUntil, "2026-12-07");
  assert.equal(period.previousSince, "2026-12-01");

  const withToday = periodsModule.getCompleteAccountLocalPeriod(7, "Asia/Kolkata", {
    now: fixedNow,
    includeToday: true,
  });
  assert.equal(withToday.until, "2026-12-15");
  assert.equal(withToday.since, "2026-12-09");
});

test("P1.1.5 MetricImportService parses Meta and Google CSV exports and populates analytics cleanly", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "CSV Pilot Agency" } });
  const client = await prisma.client.create({ data: { name: "Pune Coaching", agencyId: agency.id } });

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const metaCsv = [
    "Reporting starts,Campaign name,Amount spent (INR),Impressions,Link clicks,Leads",
    `${yesterday},"Lead Gen - Pune","₹2,500.00",10000,250,10`,
    `${yesterday},"Total","₹2,500.00",10000,250,10`,
  ].join("\n");

  const metaResult = await importModule.MetricImportService.importCsvForClient({
    clientId: client.id,
    platform: "META",
    csvText: metaCsv,
    sourceType: "CSV_IMPORT",
    defaultCurrency: "INR",
  });

  assert.equal(metaResult.imported, 1);
  assert.equal(metaResult.skipped, 1); // Total row skipped
  assert.equal(metaResult.sourceType, "CSV_IMPORT");

  const googleCsv = [
    "Campaign report",
    "Last 30 days",
    "Day,Campaign ID,Campaign,Cost,Impr.,Clicks,Conversions,Conv. value,Currency code",
    `${yesterday},g-9001,Search Brand,1500,4000,120,6,6000,INR`,
  ].join("\n");

  const googleResult = await importModule.MetricImportService.importCsvForClient({
    clientId: client.id,
    platform: "GOOGLE",
    csvText: googleCsv,
    sourceType: "SHEETS_IMPORT",
  });

  assert.equal(googleResult.imported, 1);
  assert.equal(googleResult.sourceType, "SHEETS_IMPORT");

  const summary = await analyticsModule.AnalyticsService.getAgencySummary(agency.id, 7);
  assert.equal(summary.spend, 4000);
  assert.equal(summary.conversions, 16);
  assert.equal(summary.cpa, 250);
  assert.equal(summary.byPlatform.length, 2);
  assert.ok(summary.freshness.lastSyncedAt !== null);
});

test("P2.2 landing page contains no unsubstantiated stats or 404 footer links", () => {
  const landing = fs.readFileSync(path.join(process.cwd(), "app/page.tsx"), "utf8");
  assert.doesNotMatch(landing, /500\+ Agencies|₹50Cr\+|Priya Sharma|Rahul Verma|Ananya Krishnan/);
  assert.doesNotMatch(landing, /href="\/(integrations|changelog|about|blog|careers)"/);
  assert.match(landing, /href="\/contact"/);
  assert.ok(fs.existsSync(path.join(process.cwd(), "app/contact/page.tsx")));
  assert.ok(fs.existsSync(path.join(process.cwd(), "app/api/contact/route.ts")));
});

test("P3.2.2 policy rate limiter isolates tenants and returns Retry-After header", () => {
  const agencyA = {
    scope: "agency" as const,
    identifier: `ag-a-${Date.now()}`,
    endpoint: "sync:client",
    limit: 2,
    windowMs: 60_000,
  };
  const agencyB = {
    ...agencyA,
    identifier: `ag-b-${Date.now()}`,
  };

  assert.equal(rateLimitModule.checkPolicyRateLimit(agencyA).allowed, true);
  assert.equal(rateLimitModule.checkPolicyRateLimit(agencyA).allowed, true);
  const blockedA = rateLimitModule.checkPolicyRateLimit(agencyA);
  assert.equal(blockedA.allowed, false);

  const headers = rateLimitModule.buildRateLimitHeaders(blockedA, agencyA.limit);
  assert.equal(headers["X-RateLimit-Remaining"], "0");
  assert.ok(Number(headers["Retry-After"]) >= 1);

  // Agency B must be unaffected by Agency A's burst
  assert.equal(rateLimitModule.checkPolicyRateLimit(agencyB).allowed, true);
});
