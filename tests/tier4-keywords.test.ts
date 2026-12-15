import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-tier4-keywords-"));
const dbPath = path.join(tempDir, "test.db");
const dbUrl = `file:${dbPath.replace(/\\/g, "/")}`;

process.env.DATABASE_URL = dbUrl;
process.env.NEXTAUTH_SECRET = "test-nextauth-secret-32-chars-minimum";
process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-32-chars-min";
process.env.GOOGLE_ADS_API_VERSION = "v25";
process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-dev-token-123";

let prisma: typeof import("@/lib/prisma").prisma;
let keywordsModule: typeof import("@/lib/services/keywords");
let googleAdsModule: typeof import("@/lib/integrations/google-ads");
let quotaModule: typeof import("@/lib/services/quotas");
let routerModule: typeof import("@/lib/services/ai/router");
let errorModule: typeof import("@/lib/integrations/errors");

before(async () => {
  execSync("npx prisma migrate deploy", {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: "pipe",
  });

  ({ prisma } = await import("@/lib/prisma"));
  keywordsModule = await import("@/lib/services/keywords");
  googleAdsModule = await import("@/lib/integrations/google-ads");
  quotaModule = await import("@/lib/services/quotas");
  routerModule = await import("@/lib/services/ai/router");
  errorModule = await import("@/lib/integrations/errors");
});

after(async () => {
  await prisma?.$disconnect();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows SQLite handle release race
  }
});

test("CSV parser handles UTF-8 BOM, UTF-16LE, preamble rows, Total gym vs Total, PII redaction, and duplicate deduplication", async () => {
  const csvWithBomAndPreamble =
    "\uFEFFSearch terms report\n" +
    "1 Dec 2026 - 14 Dec 2026\n" +
    "Search term,Campaign,Ad group,Impr.,Clicks,Cost,Conversions\n" +
    '"Total gym\nmembership pune",Search - Fitness,Gym Core,"1,200",45,"₹1,250.50",2.5\n' +
    '"Total care clinic",Search - Clinic,Clinic Core,800,30,"$420.00",3\n' +
    '"contact rahul@clinic.in or +91 98765 43210",Search - Brand,Support,50,12,₹300.00,0\n' +
    '"call 9123456789 for appointment",Search - Brand,Support,40,8,₹180.00,1\n' +
    "Total,Search - Fitness,,2090,95,₹2150.50,6.5\n" +
    "Total: Filtered search terms,,,2090,95,₹2150.50,6.5\n" +
    "Total account,,,2090,95,₹2150.50,6.5\n";

  const parsed = keywordsModule.parseSearchTermsCsv(csvWithBomAndPreamble);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].searchTerm, "Total gym membership pune");
  assert.equal(parsed[0].impressions, 1200);
  assert.equal(parsed[0].clicks, 45);
  assert.equal(parsed[0].spendMicros, 1_250_500_000);
  assert.equal(parsed[0].conversions, 2.5);

  assert.equal(parsed[1].searchTerm, "Total care clinic");
  assert.equal(parsed[1].spendMicros, 420_000_000);

  // PII redaction
  assert.ok(!parsed[2].searchTerm.includes("rahul@clinic.in"));
  assert.ok(!parsed[2].searchTerm.includes("98765 43210"));
  assert.match(parsed[2].searchTerm, /\[REDACTED_EMAIL\]/);
  assert.match(parsed[2].searchTerm, /\[REDACTED_PHONE\]/);

  assert.ok(!parsed[3].searchTerm.includes("9123456789"));
  assert.match(parsed[3].searchTerm, /\[REDACTED_PHONE\]/);

  // UTF-16LE Buffer support
  const utf16Csv =
    "Search term,Impr.,Clicks,Cost,Conversions\n" +
    "dental implant pune,500,20,₹500.00,2\n";
  const utf16BomBuffer = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(utf16Csv, "utf16le"),
  ]);
  const parsedUtf16 = keywordsModule.parseSearchTermsCsv(utf16BomBuffer);
  assert.equal(parsedUtf16.length, 1);
  assert.equal(parsedUtf16[0].searchTerm, "dental implant pune");

  // Duplicate upload deduplication via sourceFingerprint
  const agency = await prisma.agency.create({ data: { name: "Keyword Agency" } });
  const client = await prisma.client.create({
    data: { agencyId: agency.id, name: "Gym Client" },
  });

  const firstImport = await keywordsModule.KeywordDiscoveryService.importSearchTermsCsv({
    agencyId: agency.id,
    clientId: client.id,
    csvInput: csvWithBomAndPreamble,
    protectedBrandTerms: ["Total care clinic"],
  });
  assert.equal(firstImport.deduplicated, false);
  assert.equal(firstImport.ideaCount, 4);

  const duplicateImport = await keywordsModule.KeywordDiscoveryService.importSearchTermsCsv({
    agencyId: agency.id,
    clientId: client.id,
    csvInput: csvWithBomAndPreamble,
    protectedBrandTerms: ["Total care clinic"],
  });
  assert.equal(duplicateImport.deduplicated, true);
  assert.equal(duplicateImport.batchId, firstImport.batchId);

  const batchCount = await prisma.keywordImportBatch.count({
    where: { agencyId: agency.id, clientId: client.id },
  });
  assert.equal(batchCount, 1);
});

test("Negative-keyword mining respects protectedBrandTerms, conversion lag caveats, and zero-account-conversion fallback", () => {
  // Batch with tracked conversions (> 0)
  const mixed = keywordsModule.clusterAndMineKeywords(
    [
      {
        keyword: "Acme Clinic reviews",
        metricsSource: "SEARCH_TERM_CSV",
        impressions: 500,
        clicks: 25,
        spendMicros: 750_000_000,
        conversions: 0,
      },
      {
        keyword: "Acme Clinic jobs",
        metricsSource: "SEARCH_TERM_CSV",
        impressions: 300,
        clicks: 18,
        spendMicros: 400_000_000,
        conversions: 0,
      },
      {
        keyword: "generic clinic free pdf",
        metricsSource: "SEARCH_TERM_CSV",
        impressions: 400,
        clicks: 12,
        spendMicros: 300_000_000,
        conversions: 0,
      },
      {
        keyword: "dental implant cost pune",
        metricsSource: "SEARCH_TERM_CSV",
        impressions: 900,
        clicks: 40,
        spendMicros: 800_000_000,
        conversions: 4,
      },
      {
        keyword: "dentist near me consultation",
        metricsSource: "SEARCH_TERM_CSV",
        impressions: 600,
        clicks: 14,
        spendMicros: 500_000_000,
        conversions: 0,
      },
    ],
    { protectedBrandTerms: ["Acme Clinic"] }
  );

  // Protected brand terms must NEVER be flagged as negatives even with 0 conversions or negative modifiers
  const brandReview = mixed.find((k) => k.keyword === "Acme Clinic reviews")!;
  assert.equal(brandReview.intent, "BRAND");
  assert.equal(brandReview.isNegativeCandidate, false);
  assert.equal(brandReview.matchTypeSuggestion, "EXACT");

  const brandJobs = mixed.find((k) => k.keyword === "Acme Clinic jobs")!;
  assert.equal(brandJobs.intent, "BRAND");
  assert.equal(brandJobs.isNegativeCandidate, false);

  // High-click 0-conversion term gets negative candidate with conversion lag caveat
  const wastedTerm = mixed.find((k) => k.keyword === "dentist near me consultation")!;
  assert.equal(wastedTerm.intent, "NEGATIVE_CANDIDATE");
  assert.equal(wastedTerm.isNegativeCandidate, true);
  assert.equal(wastedTerm.matchTypeSuggestion, "NEGATIVE");
  assert.match(wastedTerm.negativeReason ?? "", /conversion lag/i);

  // Converting winner gets EXACT
  const winner = mixed.find((k) => k.keyword === "dental implant cost pune")!;
  assert.equal(winner.intent, "TRANSACTIONAL");
  assert.equal(winner.matchTypeSuggestion, "EXACT");
  assert.equal(winner.isNegativeCandidate, false);

  // Zero-account-conversion fallback: when entire batch has 0 conversions,
  // non-modifier terms with clicks should NOT be blindly marked negative
  const zeroConvBatch = keywordsModule.clusterAndMineKeywords([
    {
      keyword: "dental implant clinic pune",
      metricsSource: "SEARCH_TERM_CSV",
      impressions: 700,
      clicks: 22,
      spendMicros: 600_000_000,
      conversions: 0,
    },
    {
      keyword: "dental clinic hiring jobs",
      metricsSource: "SEARCH_TERM_CSV",
      impressions: 200,
      clicks: 10,
      spendMicros: 200_000_000,
      conversions: 0,
    },
  ]);

  const nonModifier = zeroConvBatch.find((k) => k.keyword === "dental implant clinic pune")!;
  assert.equal(nonModifier.isNegativeCandidate, false);

  const explicitNegModifier = zeroConvBatch.find((k) => k.keyword === "dental clinic hiring jobs")!;
  assert.equal(explicitNegModifier.isNegativeCandidate, true);
  assert.match(explicitNegModifier.negativeReason ?? "", /0 tracked conversions/i);
});

test("CSV export neutralizes spreadsheet formula injection and enforces agency scoping", async () => {
  const agencyA = await prisma.agency.create({ data: { name: "Export Agency A" } });
  const agencyB = await prisma.agency.create({ data: { name: "Export Agency B" } });
  const clientA = await prisma.client.create({
    data: { agencyId: agencyA.id, name: "Export Client A" },
  });

  const formulaCsv = [
    "Search term,Impr.,Clicks,Cost,Conversions",
    '"=CMD(\'calc\')",100,10,₹100.00,1',
    '"+1+1",100,10,₹100.00,1',
    '"-2+3",100,10,₹100.00,1',
    '"@SUM(A1:A2)",100,10,₹100.00,1',
    '"\t=HYPERLINK(\"http://evil.com\")",100,10,₹100.00,1',
  ].join("\n");

  const imported = await keywordsModule.KeywordDiscoveryService.importSearchTermsCsv({
    agencyId: agencyA.id,
    clientId: clientA.id,
    csvInput: formulaCsv,
  });

  const exportedCsv = await keywordsModule.KeywordDiscoveryService.exportKeywordClusterCsv(
    imported.clusterIds[0],
    agencyA.id
  );
  assert.ok(exportedCsv);

  // Every formula prefix must be neutralized with leading single-quote inside quotes
  assert.match(exportedCsv, /"'=CMD\('calc'\)"/);
  assert.match(exportedCsv, /"'\+1\+1"/);
  assert.match(exportedCsv, /"'-2\+3"/);
  assert.match(exportedCsv, /"'@SUM\(A1:A2\)"/);

  // Cross-agency export must return null
  const crossAgencyExport = await keywordsModule.KeywordDiscoveryService.exportKeywordClusterCsv(
    imported.clusterIds[0],
    agencyB.id
  );
  assert.equal(crossAgencyExport, null);
});

test("fetchGoogleKeywordIdeas uses generateKeywordIdeas REST path, login-customer-id, Explorer fallback, error classification, and ProviderRateSlot 1 req/sec spacing", async () => {
  const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: string }> = [];

  // 1. Explorer-tier DEVELOPER_TOKEN_NOT_APPROVED -> graceful fallback
  const explorerRes = await googleAdsModule.fetchGoogleKeywordIdeas(
    "test-access-token",
    "123-456-7890",
    {
      seedKeywords: ["crm software"],
      loginCustomerId: "999-888-7777",
      geoTargetIds: ["2356"],
      skipWaitForTests: true,
      fetchFn: async (input, init) => {
        capturedRequests.push({
          url: String(input),
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: String(init?.body ?? ""),
        });
        return new Response(
          JSON.stringify({
            error: {
              code: 403,
              message: "The caller does not have permission",
              status: "PERMISSION_DENIED",
              details: [
                {
                  errors: [
                    {
                      errorCode: { authorizationError: "DEVELOPER_TOKEN_NOT_APPROVED" },
                      message: "The developer token is only approved for use with test accounts.",
                    },
                  ],
                  requestId: "req-explorer-001",
                },
              ],
            },
          }),
          { status: 403, headers: { "request-id": "req-explorer-001" } }
        );
      },
    }
  );

  assert.equal(capturedRequests.length, 1);
  assert.equal(
    capturedRequests[0].url,
    "https://googleads.googleapis.com/v25/customers/1234567890:generateKeywordIdeas"
  );
  assert.equal(capturedRequests[0].headers["login-customer-id"], "9998887777");
  assert.equal(explorerRes.available, false);
  assert.equal(explorerRes.reason, "PLANNING_UNAVAILABLE_USE_CSV");
  assert.equal(explorerRes.requestId, "req-explorer-001");
  assert.deepEqual(explorerRes.ideas, []);
  assert.equal(explorerRes.slot?.waitMs, 0);
  assert.equal(explorerRes.slot?.dailyCount, 1);

  // 2. Second immediate call for same customer triggers ProviderRateSlot 1 req/sec waitMs > 0
  const secondRes = await googleAdsModule.fetchGoogleKeywordIdeas(
    "test-access-token",
    "123-456-7890",
    {
      seedKeywords: ["crm software"],
      skipWaitForTests: true,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                text: "best crm software india",
                keywordIdeaMetrics: {
                  avgMonthlySearches: "5400",
                  competition: "HIGH",
                  competitionIndex: "82",
                  lowTopOfPageBidMicros: "25000000",
                  highTopOfPageBidMicros: "85000000",
                },
              },
            ],
          }),
          { status: 200, headers: { "request-id": "req-planner-002" } }
        ),
    }
  );

  assert.equal(secondRes.available, true);
  assert.equal(secondRes.ideas.length, 1);
  assert.equal(secondRes.ideas[0].avgMonthlySearches, 5400);
  assert.equal(secondRes.ideas[0].competitionIndex, 82);
  assert.ok((secondRes.slot?.waitMs ?? 0) > 0, "Expected ProviderRateSlot to enforce 1 req/sec spacing");
  assert.equal(secondRes.slot?.dailyCount, 2);

  // Verify DB row persisted in ProviderRateSlot
  const dbSlot = await prisma.providerRateSlot.findUnique({
    where: { slotKey: "google_planner:1234567890" },
  });
  assert.equal(dbSlot?.dailyCount, 2);

  // 3. 401 AUTH_REQUIRED classification
  await assert.rejects(
    () =>
      googleAdsModule.fetchGoogleKeywordIdeas("bad-token", "555-111-2222", {
        seedKeywords: ["seo agency"],
        skipWaitForTests: true,
        fetchFn: async () =>
          new Response(JSON.stringify({ error: { status: "UNAUTHENTICATED", message: "Invalid token" } }), {
            status: 401,
            headers: { "request-id": "req-auth-401" },
          }),
      }),
    (err: unknown) =>
      err instanceof errorModule.ProviderApiError &&
      err.status === 401 &&
      err.kind === "AUTH_REQUIRED" &&
      err.message.includes("req-auth-401")
  );
});

test("AI keyword expansion uses single-owner metering (no double charge on miss, 0 credits on cache hit) and sets all real metrics to null", async () => {
  const agency = await prisma.agency.create({ data: { name: "AI Metering Agency" } });
  const client = await prisma.client.create({
    data: { agencyId: agency.id, name: "AI Metering Client" },
  });

  // 1st run (cache miss): reserve credits -> runDiscoveryJob(reservationId)
  const res1 = await quotaModule.QuotaService.reserveAiCredits({
    agencyId: agency.id,
    clientId: client.id,
    workflowType: "keyword_discovery",
    creditUnits: routerModule.WORKFLOW_BUDGETS.keyword_discovery.creditUnits,
  });
  assert.equal(res1.allowed, true);
  assert.ok(res1.reservationId);

  const run1 = await keywordsModule.KeywordDiscoveryService.runDiscoveryJob({
    agencyId: agency.id,
    clientId: client.id,
    seedKeywords: ["digital marketing agency"],
    language: "English",
    geography: "India",
    reservationId: res1.reservationId,
  });

  assert.equal(run1.cacheHit, false);
  assert.ok(run1.clusterIds.length > 0);
  assert.ok(run1.ideaCount > 0);

  // Verify single-owner metering: exactly 1 UsageEvent for miss, finalized with expected credits
  const eventsAfterMiss = await prisma.usageEvent.findMany({
    where: { agencyId: agency.id, workflowType: "keyword_discovery" },
  });
  assert.equal(eventsAfterMiss.length, 1);
  assert.equal(eventsAfterMiss[0].id, res1.reservationId);
  assert.equal(eventsAfterMiss[0].reservationStatus, "FINALIZED");
  assert.equal(
    eventsAfterMiss[0].creditUnits,
    routerModule.WORKFLOW_BUDGETS.keyword_discovery.creditUnits
  );

  // Verify strict provenance: every AI_EXPANSION idea has all 8 real metrics strictly null
  const persistedIdeas = await prisma.keywordIdea.findMany({
    where: { clusterId: { in: run1.clusterIds } },
  });
  assert.ok(persistedIdeas.length > 0);
  for (const idea of persistedIdeas) {
    assert.equal(idea.metricsSource, "AI_EXPANSION");
    assert.equal(idea.impressions, null);
    assert.equal(idea.clicks, null);
    assert.equal(idea.spendMicros, null);
    assert.equal(idea.conversions, null);
    assert.equal(idea.avgMonthlySearches, null);
    assert.equal(idea.competitionIndex, null);
    assert.equal(idea.lowTopOfPageBidMicros, null);
    assert.equal(idea.highTopOfPageBidMicros, null);
  }

  // 2nd run with identical seeds (cache hit): pre-reserved credits must be RELEASED (0 credits)
  const res2 = await quotaModule.QuotaService.reserveAiCredits({
    agencyId: agency.id,
    clientId: client.id,
    workflowType: "keyword_discovery",
    creditUnits: routerModule.WORKFLOW_BUDGETS.keyword_discovery.creditUnits,
  });
  assert.equal(res2.allowed, true);
  assert.ok(res2.reservationId);

  const run2 = await keywordsModule.KeywordDiscoveryService.runDiscoveryJob({
    agencyId: agency.id,
    clientId: client.id,
    seedKeywords: ["digital marketing agency"],
    language: "English",
    geography: "India",
    reservationId: res2.reservationId,
  });

  assert.equal(run2.cacheHit, true);

  const releasedRow = await prisma.usageEvent.findUnique({
    where: { id: res2.reservationId },
  });
  assert.equal(releasedRow?.reservationStatus, "RELEASED");
  assert.equal(releasedRow?.creditUnits, 0);

  const cacheHitEvents = await prisma.usageEvent.findMany({
    where: { agencyId: agency.id, workflowType: "keyword_discovery", cacheHit: true },
  });
  assert.equal(cacheHitEvents.length, 1);
  assert.equal(cacheHitEvents[0].creditUnits, 0);
});
