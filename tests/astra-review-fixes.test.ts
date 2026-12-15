import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { createClient } from "@libsql/client";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-astra-fixes-"));
const dbPath = path.join(tempDir, "test.db");
const dbUrl = `file:${dbPath.replace(/\\/g, "/")}`;

process.env.DATABASE_URL = dbUrl;
process.env.AUTH_SECRET = "test-secret-key-for-astra-review-fixes-32chars!!";
process.env.AUTH_URL = "http://localhost:3000";
process.env.CRON_SECRET = "test-cron-secret-astra-fixes-1234";

let prisma: typeof import("@/lib/prisma").prisma;
let rbac: typeof import("@/lib/auth/rbac");
let ssrf: typeof import("@/lib/security/ssrf");
let jobModule: typeof import("@/lib/services/jobs");
let reportModule: typeof import("@/lib/services/report");
let quotaModule: typeof import("@/lib/services/quotas");
let billingModule: typeof import("@/lib/services/billing");
let metaModule: typeof import("@/lib/integrations/meta");
let oauthModule: typeof import("@/lib/integrations/oauth-state");
let importModule: typeof import("@/lib/services/import-metrics");
let analyticsModule: typeof import("@/lib/services/analytics");
let errorModule: typeof import("@/lib/integrations/errors");
let normalizeModule: typeof import("@/scripts/normalize-libsql-timestamps");

before(async () => {
  execSync("npx prisma migrate deploy", {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: "pipe",
  });

  ({ prisma } = await import("@/lib/prisma"));
  rbac = await import("@/lib/auth/rbac");
  ssrf = await import("@/lib/security/ssrf");
  jobModule = await import("@/lib/services/jobs");
  reportModule = await import("@/lib/services/report");
  quotaModule = await import("@/lib/services/quotas");
  billingModule = await import("@/lib/services/billing");
  metaModule = await import("@/lib/integrations/meta");
  oauthModule = await import("@/lib/integrations/oauth-state");
  importModule = await import("@/lib/services/import-metrics");
  analyticsModule = await import("@/lib/services/analytics");
  errorModule = await import("@/lib/integrations/errors");
  normalizeModule = await import("@/scripts/normalize-libsql-timestamps");
});

after(async () => {
  await prisma?.$disconnect();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows SQLite handle release race
  }
});

test("C1: RBAC strictly requires isSuperAdmin === true, never role === SUPER_ADMIN alone", () => {
  const spoofedActor = { role: "SUPER_ADMIN" as const, isSuperAdmin: false, agencyId: "agency-a" };
  assert.equal(rbac.canPerformAction(spoofedActor, "agency:update_plan"), false);
  assert.equal(rbac.canPerformAction(spoofedActor, "client:create", "agency-b"), false);
  assert.equal(rbac.canPerformAction(spoofedActor, "client:delete", "agency-b"), false);

  const realSuperAdmin = { role: "ADMIN" as const, isSuperAdmin: true, agencyId: "agency-a" };
  assert.equal(rbac.canPerformAction(realSuperAdmin, "agency:update_plan"), true);
  assert.equal(rbac.canPerformAction(realSuperAdmin, "client:create", "agency-b"), true);
});

test("C2 + M8 + H9 + H10: Agency-scoped idempotency, tenant checks, stale lease reclaim, and complete purge", async () => {
  const agencyA = await prisma.agency.create({ data: { name: "Agency A" } });
  const agencyB = await prisma.agency.create({ data: { name: "Agency B" } });
  const clientA = await prisma.client.create({
    data: {
      agencyId: agencyA.id,
      name: "Client A",
      reportRecipients: "owner@clienta.in",
      autoSendReports: true,
    },
  });
  const clientB = await prisma.client.create({
    data: { agencyId: agencyB.id, name: "Client B" },
  });

  // Same raw idempotency key in two different agencies must NOT collide
  const jobA = await jobModule.JobQueueService.enqueue({
    agencyId: agencyA.id,
    clientId: clientA.id,
    jobType: "AD_COPYWRITING",
    idempotencyKey: "shared-key-1",
    payload: {
      clientId: clientA.id,
      channel: "GOOGLE",
      brief: "Performance campaign for clinic leads in Bengaluru",
    },
  });
  const jobB = await jobModule.JobQueueService.enqueue({
    agencyId: agencyB.id,
    clientId: clientB.id,
    jobType: "AD_COPYWRITING",
    idempotencyKey: "shared-key-1",
    payload: {
      clientId: clientB.id,
      channel: "META",
      brief: "Retargeting offer for D2C skincare store in Mumbai",
    },
  });
  assert.notEqual(jobA.job.id, jobB.job.id);

  // Registered AD_COPYWRITING handler succeeds
  const processedA = await jobModule.JobQueueService.processJobById(jobA.job.id);
  assert.equal(processedA?.status, "COMPLETED");

  // Cross-agency job payload (Agency A trying to run on Agency B's client) MUST fail
  const crossTenantJob = await jobModule.JobQueueService.enqueue({
    agencyId: agencyA.id,
    clientId: clientB.id,
    jobType: "DATA_PURGE",
    payload: { clientId: clientB.id },
    maxAttempts: 1,
  });
  const processedCross = await jobModule.JobQueueService.processJobById(crossTenantJob.job.id);
  assert.equal(processedCross?.status, "DEAD_LETTER");
  assert.match(processedCross?.lastError ?? "", /cross-agency job execution denied/i);

  // Stale RUNNING job lease reclaim
  const staleJob = await prisma.backgroundJob.create({
    data: {
      agencyId: agencyA.id,
      clientId: clientA.id,
      jobType: "AD_COPYWRITING",
      status: "RUNNING",
      startedAt: new Date(Date.now() - 20 * 60 * 1000),
      payload: {
        clientId: clientA.id,
        channel: "GOOGLE",
        brief: "Recovered stale copywriting job",
      },
    },
  });
  const reclaimed = await jobModule.JobQueueService.reclaimStaleRunningJobs();
  assert.ok(reclaimed >= 1);
  const reloadedStale = await prisma.backgroundJob.findUnique({ where: { id: staleJob.id } });
  assert.equal(reloadedStale?.status, "QUEUED");

  // H10: Complete DATA_PURGE deletes all child entities and clears recipient PII
  await prisma.campaignMetric.create({
    data: {
      clientId: clientA.id,
      platform: "GOOGLE",
      campaignId: "cmp-purge",
      date: new Date("2026-12-10T00:00:00.000Z"),
      spend: 500,
      impressions: 1000,
      clicks: 40,
      conversions: 2,
    },
  });
  await prisma.brandVoiceProfile.create({
    data: {
      agencyId: agencyA.id,
      clientId: clientA.id,
      offer: "Free consultation",
      targetAudience: "Founders",
    },
  });
  await prisma.researchBrief.create({
    data: {
      agencyId: agencyA.id,
      clientId: clientA.id,
      topic: "Competitor offers",
      summary: "Summary",
      findings: [],
      sources: {
        create: {
          sourceUrl: "https://example.com",
          sourceTitle: "Example",
          quotedSnippet: "Snippet",
        },
      },
    },
  });

  const purgeJob = await jobModule.JobQueueService.enqueue({
    agencyId: agencyA.id,
    clientId: clientA.id,
    jobType: "DATA_PURGE",
    payload: { clientId: clientA.id },
  });
  const purgeRes = await jobModule.JobQueueService.processJobById(purgeJob.job.id);
  assert.equal(purgeRes?.status, "COMPLETED");

  const [metricsLeft, draftsLeft, voicesLeft, briefsLeft, updatedClientA] = await Promise.all([
    prisma.campaignMetric.count({ where: { clientId: clientA.id } }),
    prisma.adCopyDraft.count({ where: { clientId: clientA.id } }),
    prisma.brandVoiceProfile.count({ where: { clientId: clientA.id } }),
    prisma.researchBrief.count({ where: { clientId: clientA.id } }),
    prisma.client.findUnique({ where: { id: clientA.id } }),
  ]);
  assert.equal(metricsLeft, 0);
  assert.equal(draftsLeft, 0);
  assert.equal(voicesLeft, 0);
  assert.equal(briefsLeft, 0);
  assert.equal(updatedClientA?.reportRecipients, null);
  assert.equal(updatedClientA?.autoSendReports, false);
});

test("H1: SSRF guard blocks IPv6, IPv4-mapped IPv6, CGNAT, DNS rebinding, and oversized streams", async () => {
  const blockedUrls = [
    "http://100.64.0.1/",
    "http://198.51.100.1/",
    "http://[::1]/",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[64:ff9b::127.0.0.1]/",
  ];

  for (const url of blockedUrls) {
    assert.throws(() => ssrf.assertSafePublicUrl(url), /Blocked/i, `Expected ${url} to be blocked`);
  }

  // DNS resolution returning private IP must be rejected
  await assert.rejects(
    () =>
      ssrf.assertSafeResolvedPublicUrl("https://rebind.example.com/offer", async () => [
        { address: "169.254.169.254", family: 4 },
      ]),
    /Blocked DNS resolution/i
  );

  // Oversized streaming body without Content-Length header must be cancelled & rejected
  const bigStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(600));
      controller.enqueue(new Uint8Array(600));
      controller.close();
    },
  });
  await assert.rejects(
    () =>
      ssrf.safeFetchPublicPage("https://public.example.com/big", {
        maxBytes: 1000,
        lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchFn: async () => new Response(bigStream, { status: 200 }),
      }),
    /exceeded maximum allowed size/i
  );
});

test("H2 + H3 + H4: Populated DB migration, Turso complete SQL parity, and PrismaLibSql +00:00 timestamp queries", async () => {
  // H3: Apply migrations incrementally on a DB that already has CampaignMetric rows before 20261215133000
  const popDbPath = path.join(tempDir, "populated-migration.db");
  const popClient = createClient({ url: `file:${popDbPath.replace(/\\/g, "/")}` });
  const migrationDirs = [
    "0001_init",
    "20260108162310_add_invitations_and_pricing_tier",
    "20261215120000_add_oauth_attempts_and_metric_fields",
  ];
  for (const dir of migrationDirs) {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "prisma", "migrations", dir, "migration.sql"),
      "utf8"
    );
    await popClient.executeMultiple(sql);
  }
  // Insert pre-existing Agency, Client, and CampaignMetric rows (with integer timestamps as native Prisma SQLite writes)
  const tsMs = Date.parse("2026-12-10T00:00:00.000Z");
  await popClient.execute({
    sql: `INSERT INTO "Agency" ("id","name","createdAt","updatedAt") VALUES ('ag1','Pop Agency',?,?)`,
    args: [tsMs, tsMs],
  });
  await popClient.execute({
    sql: `INSERT INTO "Client" ("id","agencyId","name","createdAt","updatedAt") VALUES ('cl1','ag1','Pop Client',?,?)`,
    args: [tsMs, tsMs],
  });
  await popClient.execute({
    sql: `INSERT INTO "CampaignMetric" ("id","clientId","platform","campaignId","date","spend","impressions","clicks","conversions","createdAt") VALUES ('m1','cl1','GOOGLE','cmp1',?,1000,5000,100,5,?)`,
    args: [tsMs, tsMs],
  });

  // Now apply the remaining migrations including 20261215133000
  for (const dir of [
    "20261215133000_add_sync_freshness_import_source_and_contact",
    "20261215141000_add_tier3a_core_models",
    "20261215143000_add_tier3b_jobs_audit_copy_research",
  ]) {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "prisma", "migrations", dir, "migration.sql"),
      "utf8"
    );
    await popClient.executeMultiple(sql);
  }

  // Also test H4: normalize integer + legacy Z timestamps and query via actual PrismaLibSql
  await popClient.execute(
    `UPDATE "CampaignMetric" SET "syncedAt" = '2026-12-10T00:00:00.000Z' WHERE "id" = 'm1'`
  );
  const normalizedCount = await normalizeModule.normalizeLibSqlTimestamps(popClient);
  assert.ok(normalizedCount >= 6);

  const libsqlPrisma = new PrismaClient({
    adapter: new PrismaLibSql({ url: `file:${popDbPath.replace(/\\/g, "/")}` }),
  });
  try {
    const targetDate = new Date("2026-12-10T00:00:00.000Z");
    const found = await libsqlPrisma.campaignMetric.findUnique({
      where: {
        clientId_platform_campaignId_date: {
          clientId: "cl1",
          platform: "GOOGLE",
          campaignId: "cmp1",
          date: targetDate,
        },
      },
    });
    assert.ok(found, "PrismaLibSql must find normalized CampaignMetric by exact Date equality");

    // Upsert on the same composite key MUST update the existing row, not insert a duplicate
    await libsqlPrisma.campaignMetric.upsert({
      where: {
        clientId_platform_campaignId_date: {
          clientId: "cl1",
          platform: "GOOGLE",
          campaignId: "cmp1",
          date: targetDate,
        },
      },
      update: { spend: 1500 },
      create: {
        clientId: "cl1",
        platform: "GOOGLE",
        campaignId: "cmp1",
        date: targetDate,
        spend: 1500,
        impressions: 5000,
        clicks: 100,
        conversions: 5,
      },
    });
    const totalRows = await libsqlPrisma.campaignMetric.count({ where: { clientId: "cl1" } });
    assert.equal(totalRows, 1, "Upsert after normalization must not create duplicate rows");
  } finally {
    await libsqlPrisma.$disconnect();
    popClient.close();
  }

  // H2: turso-complete-migration.sql must cleanly create all 30 tables on a blank DB
  const tursoDbPath = path.join(tempDir, "turso-complete.db");
  const tursoClient = createClient({ url: `file:${tursoDbPath.replace(/\\/g, "/")}` });
  try {
    const completeSql = fs.readFileSync(
      path.join(process.cwd(), "turso-complete-migration.sql"),
      "utf8"
    );
    await tursoClient.executeMultiple(completeSql);
    const tablesRes = await tursoClient.execute(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
    );
    assert.equal(tablesRes.rows.length, 38);
  } finally {
    tursoClient.close();
  }
});

test("H5 + M4 + M2: Scoped OAuth cookies, Meta alias deduplication, and pagination truncation error", async () => {
  const c1 = oauthModule.getOAuthBindingCookieName("aaaa1111bbbb2222cccc3333");
  const c2 = oauthModule.getOAuthBindingCookieName("zzzz9999yyyy8888xxxx7777");
  assert.notEqual(c1, c2);

  // Overlapping alias types must not double-count
  const conv = metaModule.extractMetaConversions(
    [
      { action_type: "lead", value: "4" },
      { action_type: "offsite_conversion.fb_pixel_lead", value: "4" },
    ],
    ["lead", "offsite_conversion.fb_pixel_lead"]
  );
  assert.equal(conv, 4);

  // Truncated pagination must throw explicit ProviderApiError rather than silently dropping pages
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        data: [{ campaign_id: "c1", spend: "10", date_start: "2026-12-10" }],
        paging: { next: "https://graph.facebook.com/v22.0/act_123/insights?after=cursor2" },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )) as typeof fetch;

  try {
    await assert.rejects(
      () => metaModule.fetchMetaInsights("token-123", "123", { maxPages: 1 }),
      /pagination exceeded maximum page limit/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("H6: Concurrent ReportService.deliverReport sends strictly once via atomic SENDING claim", async () => {
  const agency = await prisma.agency.create({ data: { name: "Concurrent Mail Agency" } });
  const client = await prisma.client.create({
    data: {
      agencyId: agency.id,
      name: "Concurrent Client",
      reportRecipients: "cmo@concurrent.in",
      autoSendReports: true,
    },
  });
  const report = await reportModule.ReportService.generateForClient(client.id, 7);

  let sentCalls = 0;
  const slowMailer = async () => {
    sentCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 60));
  };

  const [r1, r2] = await Promise.all([
    reportModule.ReportService.deliverReport(report.id, {
      allowAutoSendUnapproved: true,
      sendFn: slowMailer,
    }),
    reportModule.ReportService.deliverReport(report.id, {
      allowAutoSendUnapproved: true,
      sendFn: slowMailer,
    }),
  ]);

  assert.equal(sentCalls, 1);
  assert.equal(r1.sent + r2.sent, 1);
  assert.equal(r1.skippedAlreadySent + r2.skippedAlreadySent, 1);
});

test("H7 + H8: Credit reservation release/finalization and zero-limit quota enforcement", async () => {
  const agency = await prisma.agency.create({ data: { name: "Quota Zero Agency" } });
  await prisma.quotaOverride.create({
    data: {
      agencyId: agency.id,
      clientLimit: 0,
      userLimit: 0,
      aiCredits: 10,
    },
  });

  // H8: limit === 0 must block immediately, never treated as falsy unlimited
  const clientQuota = await quotaModule.QuotaService.checkClientQuota(agency.id);
  assert.equal(clientQuota.allowed, false);
  assert.equal(clientQuota.limit, 0);

  const userQuota = await quotaModule.QuotaService.checkUserQuota(agency.id);
  assert.equal(userQuota.allowed, false);
  assert.equal(userQuota.limit, 0);

  // H7: Reserve, release on failure -> credits refunded; finalize -> single UsageEvent updated
  const res1 = await quotaModule.QuotaService.reserveAiCredits({
    agencyId: agency.id,
    workflowType: "assessment",
    creditUnits: 3,
  });
  assert.equal(res1.allowed, true);
  assert.ok(res1.reservationId);

  await quotaModule.QuotaService.releaseReservation(res1.reservationId);
  const activeCreditsAfterRelease = await prisma.usageEvent.aggregate({
    where: {
      agencyId: agency.id,
      reservationStatus: { in: ["RESERVED", "FINALIZED"] },
    },
    _sum: { creditUnits: true },
  });
  assert.equal(Number(activeCreditsAfterRelease._sum.creditUnits ?? 0), 0);

  const res2 = await quotaModule.QuotaService.reserveAiCredits({
    agencyId: agency.id,
    workflowType: "assessment",
    creditUnits: 3,
  });
  await quotaModule.QuotaService.finalizeReservation(res2.reservationId, {
    provider: "GOOGLE_GEMINI",
    model: "gemini-2.5-flash",
    inputTokens: 1200,
    outputTokens: 400,
    durationMs: 420,
  });

  const events = await prisma.usageEvent.findMany({
    where: { agencyId: agency.id, reservationStatus: "FINALIZED" },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].creditUnits, 3);
  assert.equal(events[0].model, "gemini-2.5-flash");
  assert.ok(Number(events[0].estimatedCostInr) > 0);
});

test("H11: Billing webhooks enforce monotonic invoice and agency plan transitions", async () => {
  const agency = await prisma.agency.create({
    data: { name: "Monotonic Billing Agency", plan: "STARTER", billingStatus: "PILOT_MANUAL" },
  });

  const olderInvoice = await prisma.billingInvoice.create({
    data: {
      agencyId: agency.id,
      invoiceNumber: "INV-MONO-1",
      planTier: "STARTER",
      amountInr: 1499,
      gstAmountInr: 269.82,
      totalInr: 1768.82,
      status: "OPEN",
      providerOrderId: "order_old_1",
      issuedAt: new Date("2026-12-01T00:00:00.000Z"),
    },
  });
  const newerInvoice = await prisma.billingInvoice.create({
    data: {
      agencyId: agency.id,
      invoiceNumber: "INV-MONO-2",
      planTier: "GROWTH",
      amountInr: 3499,
      gstAmountInr: 629.82,
      totalInr: 4128.82,
      status: "OPEN",
      providerOrderId: "order_new_2",
      issuedAt: new Date("2026-12-10T00:00:00.000Z"),
    },
  });

  // Newer invoice captured -> agency upgraded to GROWTH/ACTIVE
  await billingModule.BillingService.applyWebhookEvent({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_2", order_id: "order_new_2" } } },
  });

  // Late payment.failed for already-PAID invoice MUST NOT regress invoice or agency
  const lateFail = await billingModule.BillingService.applyWebhookEvent({
    event: "payment.failed",
    payload: { payment: { entity: { id: "pay_2", order_id: "order_new_2" } } },
  });
  assert.equal(lateFail.action, "ignored_already_paid");

  // Out-of-order capture of older STARTER invoice MUST NOT downgrade agency from GROWTH
  const oldCapture = await billingModule.BillingService.applyWebhookEvent({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_1", order_id: "order_old_1" } } },
  });
  assert.equal(oldCapture.action, "paid_superseded_invoice");

  const [finalAgency, finalNewer, finalOlder] = await Promise.all([
    prisma.agency.findUnique({ where: { id: agency.id } }),
    prisma.billingInvoice.findUnique({ where: { id: newerInvoice.id } }),
    prisma.billingInvoice.findUnique({ where: { id: olderInvoice.id } }),
  ]);
  assert.equal(finalAgency?.plan, "GROWTH");
  assert.equal(finalAgency?.billingStatus, "ACTIVE");
  assert.equal(finalNewer?.status, "PAID");
  assert.equal(finalOlder?.status, "PAID");
});

test("L2 + M1 + M5: CSV edge cases, mixed-currency ROAS withholding, AdAccountLink freshness, and token redaction", async () => {
  // L2: Keep "Total Fitness", skip "Total", handle missing trailing cells, aggregate duplicate keys
  const csv = [
    "Day,Campaign,Cost,Impressions,Clicks,Conversions,Conv. value",
    "2026-12-10,Total Fitness Gym,500,1000,50,2,2000",
    "2026-12-10,Total Fitness Gym,300,800,30,1,1200",
    "2026-12-10,Total,800,1800,80,3,3200",
    "2026-12-11,Short Row Campaign,250",
  ].join("\n");

  const parsed = importModule.parseCampaignCsv({ csvText: csv, platform: "GOOGLE" });
  assert.equal(parsed.skipped, 1);
  assert.equal(parsed.rows.length, 2);
  const fitnessRow = parsed.rows.find((r) => r.campaignName === "Total Fitness Gym");
  assert.ok(fitnessRow);
  assert.equal(fitnessRow.spend, 800);
  assert.equal(fitnessRow.conversions, 3);
  assert.equal(fitnessRow.conversionValue, 3200);

  // M1 + M6: Mixed currencies withhold blended ROAS; AdAccountLink ACCESS_DENIED counts as failed
  const agency = await prisma.agency.create({ data: { name: "Mixed Currency Agency" } });
  const client = await prisma.client.create({
    data: { agencyId: agency.id, name: "Global Client" },
  });
  const authRow = await prisma.providerAuthorization.create({
    data: {
      agencyId: agency.id,
      provider: "GOOGLE",
      authorizedByUserId: "u1",
      accessToken: "tok",
      status: "ACTIVE",
    },
  });
  await prisma.adAccountLink.create({
    data: {
      agencyId: agency.id,
      clientId: client.id,
      authorizationId: authRow.id,
      provider: "GOOGLE",
      externalAccountId: "999",
      status: "ACCESS_DENIED",
    },
  });

  const yesterday = new Date();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  yesterday.setUTCHours(0, 0, 0, 0);

  await prisma.campaignMetric.createMany({
    data: [
      {
        clientId: client.id,
        platform: "GOOGLE",
        campaignId: "c-inr",
        date: yesterday,
        spend: 1000,
        impressions: 5000,
        clicks: 100,
        conversions: 5,
        conversionValue: 4000,
        currency: "INR",
      },
      {
        clientId: client.id,
        platform: "META",
        campaignId: "c-usd",
        date: yesterday,
        spend: 100,
        impressions: 2000,
        clicks: 50,
        conversions: 2,
        conversionValue: 300,
        currency: "USD",
      },
    ],
  });

  const summary = await analyticsModule.AnalyticsService.getAgencySummary(agency.id, 7);
  assert.equal(summary.mixedCurrencies, true);
  assert.equal(summary.roas, null);
  assert.ok(summary.freshness.failedAccountCount >= 1);

  // M5: Token redaction in diagnostics
  const sanitized = errorModule.sanitizeProviderDiagnostic(
    "Upstream failed: https://graph.facebook.com/?access_token=EAASECRET123&refresh_token=REF999 Authorization: Bearer sk-secret-token"
  );
  assert.ok(!sanitized.includes("EAASECRET123"));
  assert.ok(!sanitized.includes("REF999"));
  assert.ok(!sanitized.includes("sk-secret-token"));
});
