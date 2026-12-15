import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import test, { after, before } from "node:test";
import { createClient } from "@libsql/client";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-tier2-"));
const dbPath = path.join(tmpDir, "test.db");

process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, "/")}`;
process.env.NEXTAUTH_SECRET = "test-nextauth-secret-32-chars-minimum";
process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-32-chars-min";
process.env.CRON_SECRET = "super-secret-cron-token-for-tests";
delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
delete process.env.TURSO_DATABASE_URL;
delete process.env.META_SCOPES;
delete process.env.META_API_VERSION;
delete process.env.GOOGLE_ADS_API_VERSION;

execSync("npx prisma db push --skip-generate --accept-data-loss", {
  cwd: process.cwd(),
  env: { ...process.env },
  stdio: "pipe",
});

let prismaModule: typeof import("@/lib/prisma");
let rbacModule: typeof import("@/lib/auth/rbac");
let agencyServiceModule: typeof import("@/lib/services/agency");
let oauthStateModule: typeof import("@/lib/integrations/oauth-state");
let googleAdsModule: typeof import("@/lib/integrations/google-ads");
let metaModule: typeof import("@/lib/integrations/meta");
let analyticsModule: typeof import("@/lib/services/analytics");
let insightModule: typeof import("@/lib/services/insight");
let envModule: typeof import("@/lib/env");
let normalizeModule: typeof import("@/scripts/normalize-libsql-timestamps");

before(async () => {
  // Import env before Prisma so Prisma's dotenv loader does not inject local .env overrides
  envModule = await import("@/lib/env");
  prismaModule = await import("@/lib/prisma");
  rbacModule = await import("@/lib/auth/rbac");
  agencyServiceModule = await import("@/lib/services/agency");
  oauthStateModule = await import("@/lib/integrations/oauth-state");
  googleAdsModule = await import("@/lib/integrations/google-ads");
  metaModule = await import("@/lib/integrations/meta");
  analyticsModule = await import("@/lib/services/analytics");
  insightModule = await import("@/lib/services/insight");
  normalizeModule = await import("@/scripts/normalize-libsql-timestamps");
});

after(async () => {
  await prismaModule?.prisma.$disconnect();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may briefly retain SQLite handle after disconnect
  }
});

test("P0.1.2 RBAC matrix blocks MEMBER mutations, cross-agency writes, and self-service plan changes", async () => {
  const { canPerformAction } = rbacModule;
  const adminA = { role: "ADMIN" as const, isSuperAdmin: false, agencyId: "agency-a" };
  const memberA = { role: "MEMBER" as const, isSuperAdmin: false, agencyId: "agency-a" };
  const superAdmin = { role: "SUPER_ADMIN" as const, isSuperAdmin: true, agencyId: null };

  assert.equal(canPerformAction(adminA, "client:create", "agency-a"), true);
  assert.equal(canPerformAction(adminA, "client:delete", "agency-b"), false);
  assert.equal(canPerformAction(adminA, "agency:update_plan", "agency-a"), false);
  assert.equal(canPerformAction(memberA, "client:create", "agency-a"), false);
  assert.equal(canPerformAction(memberA, "agency:update_settings", "agency-a"), false);
  assert.equal(canPerformAction(memberA, "sync:trigger", "agency-a"), false);
  assert.equal(canPerformAction(superAdmin, "agency:update_plan", "agency-a"), true);

  const agency = await prismaModule.prisma.agency.create({
    data: { name: "RBAC Agency", plan: "STARTER" },
  });
  const updated = await agencyServiceModule.AgencyService.updateSettings(agency.id, {
    name: "RBAC Agency Renamed",
  });
  assert.equal(updated.name, "RBAC Agency Renamed");
  assert.equal(updated.plan, "STARTER");
});

test("P0.4.1 populated pricing migration succeeds and libSQL timestamp normalization is idempotent", async () => {
  const migDbPath = path.join(tmpDir, "mig-check.db");
  const client = createClient({ url: `file:${migDbPath.replace(/\\/g, "/")}` });

  try {
    const initSql = fs.readFileSync(
      path.join(process.cwd(), "prisma/migrations/0001_init/migration.sql"),
      "utf8"
    );
    for (const stmt of initSql.split(";").map((s) => s.trim()).filter(Boolean)) {
      await client.execute(stmt);
    }

    // Seed an existing pre-tier PricingPlan row and integer timestamp row
    await client.execute(
      `INSERT INTO "PricingPlan" ("id", "name", "priceMonthly", "isActive", "createdAt", "updatedAt") VALUES ('plan-1', 'Growth', 7999, 1, 1735689600000, 1735689600000)`
    );

    const secondSql = fs.readFileSync(
      path.join(
        process.cwd(),
        "prisma/migrations/20260108162310_add_invitations_and_pricing_tier/migration.sql"
      ),
      "utf8"
    );
    for (const stmt of secondSql.split(";").map((s) => s.trim()).filter(Boolean)) {
      await client.execute(stmt);
    }

    const migrated = await client.execute(`SELECT "tier", "name" FROM "PricingPlan" WHERE "id" = 'plan-1'`);
    assert.equal(migrated.rows[0]?.tier, "GROWTH");

    const thirdSql = fs.readFileSync(
      path.join(
        process.cwd(),
        "prisma/migrations/20261215120000_add_oauth_attempts_and_metric_fields/migration.sql"
      ),
      "utf8"
    );
    for (const stmt of thirdSql.split(";").map((s) => s.trim()).filter(Boolean)) {
      await client.execute(stmt);
    }

    const firstPass = await normalizeModule.normalizeLibSqlTimestamps(client);
    assert.ok(firstPass >= 2);
    const secondPass = await normalizeModule.normalizeLibSqlTimestamps(client);
    assert.equal(secondPass, 0);

    const normalized = await client.execute(`SELECT typeof("createdAt") AS t, "createdAt" FROM "PricingPlan" WHERE "id" = 'plan-1'`);
    assert.equal(normalized.rows[0]?.t, "text");
    assert.match(String(normalized.rows[0]?.createdAt), /^2025-01-01T00:00:00\.000\+00:00$/);
  } finally {
    client.close();
  }
});

test("P0.3.4 Google Ads uses configurable version without mandatory developer token; Meta defaults to ads_read", async () => {
  assert.equal(envModule.env.GOOGLE_ADS_API_VERSION, "v25");
  assert.equal(envModule.env.META_SCOPES, "ads_read");
  assert.equal(envModule.env.META_API_VERSION, "v22.0");

  let seenUrl = "";
  let seenDevToken: string | null = "unexpected";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seenUrl = String(input);
    const headers = new Headers(init?.headers);
    seenDevToken = headers.get("developer-token");
    return new Response(JSON.stringify({ resourceNames: ["customers/9876543210"] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const id = await googleAdsModule.fetchAccessibleCustomerId("plain-token");
    assert.equal(id, "9876543210");
    assert.match(seenUrl, /googleads\.googleapis\.com\/v25\/customers:listAccessibleCustomers/);
    assert.equal(seenDevToken, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P0.3.2 OAuthAttempt enforces single-use nonce, session binding, and safe returnTo", async () => {
  assert.equal(oauthStateModule.sanitizeReturnTo("//evil.com/phish"), "/dashboard/clients");
  assert.equal(oauthStateModule.sanitizeReturnTo("/\\evil.com"), "/dashboard/clients");
  assert.equal(oauthStateModule.sanitizeReturnTo("https://evil.com"), "/dashboard/clients");
  assert.equal(oauthStateModule.sanitizeReturnTo("/dashboard/clients?tab=1"), "/dashboard/clients?tab=1");

  const attempt = await oauthStateModule.createOAuthAttempt({
    provider: "google-ads",
    agencyId: "ag-1",
    clientId: "cl-1",
    initiatingUserId: "user-1",
    returnTo: "/dashboard/clients",
  });

  // Wrong user rejected with 403
  const wrongUser = await oauthStateModule.consumeOAuthAttempt({
    stateParam: attempt.state,
    provider: "google-ads",
    currentUserId: "user-2",
    sessionBinding: attempt.sessionBinding,
  });
  assert.equal(wrongUser.ok, false);
  if (!wrongUser.ok) assert.equal(wrongUser.status, 403);

  // Wrong cookie rejected with 403
  const wrongCookie = await oauthStateModule.consumeOAuthAttempt({
    stateParam: attempt.state,
    provider: "google-ads",
    currentUserId: "user-1",
    sessionBinding: "wrong-binding",
  });
  assert.equal(wrongCookie.ok, false);
  if (!wrongCookie.ok) assert.equal(wrongCookie.status, 403);

  // First valid consumption succeeds
  const first = await oauthStateModule.consumeOAuthAttempt({
    stateParam: attempt.state,
    provider: "google-ads",
    currentUserId: "user-1",
    sessionBinding: attempt.sessionBinding,
  });
  assert.equal(first.ok, true);

  // Replay rejected with 409
  const replay = await oauthStateModule.consumeOAuthAttempt({
    stateParam: attempt.state,
    provider: "google-ads",
    currentUserId: "user-1",
    sessionBinding: attempt.sessionBinding,
  });
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.status, 409);
});

test("P1.1.1 Meta Insights requests level=campaign, paginates, and counts only configured conversions", async () => {
  const seenUrls: string[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const urlStr = String(input);
    seenUrls.push(urlStr);

    if (seenUrls.length === 1) {
      return new Response(
        JSON.stringify({
          data: [
            {
              campaign_id: "camp-1",
              campaign_name: "Lead Gen Pune",
              date_start: "2026-12-10",
              spend: "1000",
              impressions: "5000",
              clicks: "120",
              actions: [
                { action_type: "lead", value: "2" },
                { action_type: "link_click", value: "50" },
                { action_type: "post_engagement", value: "10" },
              ],
            },
          ],
          paging: {
            next: "https://graph.facebook.com/v22.0/act_123/insights?after=cursor-page-2",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        data: [
          {
            campaign_id: "camp-2",
            campaign_name: "Ecommerce Sales",
            date_start: "2026-12-10",
            spend: "2000",
            impressions: "8000",
            clicks: "200",
            actions: [
              { action_type: "purchase", value: "4" },
              { action_type: "link_click", value: "90" },
            ],
            action_values: [{ action_type: "purchase", value: "10000" }],
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const rows = await metaModule.fetchMetaInsights("meta-token", "123");
    assert.equal(seenUrls.length, 2);
    assert.match(seenUrls[0], /level=campaign/);
    assert.equal(rows.length, 2);
    // 2 leads + 50 link_clicks + 10 post_engagements MUST equal 2, never 62!
    assert.equal(rows[0].conversions, 2);
    assert.equal(rows[0].conversionValue, null);
    assert.equal(rows[1].conversions, 4);
    assert.equal(rows[1].conversionValue, 10000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P1.1.2 Analytics computes weighted ROAS from conversionValue (null if absent) and separates platforms", async () => {
  const { prisma } = prismaModule;
  const agencyLead = await prisma.agency.create({ data: { name: "Lead Gen Agency" } });
  const clientLead = await prisma.client.create({
    data: { name: "Pune Institute", agencyId: agencyLead.id },
  });

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await prisma.campaignMetric.create({
    data: {
      clientId: clientLead.id,
      platform: "GOOGLE",
      campaignId: "g-lead-1",
      date: yesterday,
      spend: 500,
      impressions: 2000,
      clicks: 80,
      conversions: 5,
      conversionValue: null,
    },
  });

  const leadSummary = await analyticsModule.AnalyticsService.getAgencySummary(agencyLead.id, 7);
  // Lead-gen account without revenue input MUST report null ROAS (never 5 / 500 = 0.01x!)
  assert.equal(leadSummary.roas, null);
  assert.equal(leadSummary.cpa, 100);

  const leadTop = await analyticsModule.AnalyticsService.getTopCampaigns(agencyLead.id, 7, 5);
  assert.equal(leadTop[0].roas, null);
  assert.equal(leadTop[0].cpa, 100);

  // Ecommerce agency with attributed revenue across both platforms
  const agencyEcom = await prisma.agency.create({ data: { name: "Ecom Agency" } });
  const clientEcom = await prisma.client.create({
    data: { name: "D2C Store", agencyId: agencyEcom.id },
  });
  await prisma.campaignMetric.createMany({
    data: [
      {
        clientId: clientEcom.id,
        platform: "GOOGLE",
        campaignId: "g-shop-1",
        date: yesterday,
        spend: 1000,
        impressions: 5000,
        clicks: 150,
        conversions: 10,
        conversionValue: 4000,
      },
      {
        clientId: clientEcom.id,
        platform: "META",
        campaignId: "m-shop-1",
        date: yesterday,
        spend: 3000,
        impressions: 9000,
        clicks: 300,
        conversions: 20,
        conversionValue: 6000,
      },
    ],
  });

  const ecomSummary = await analyticsModule.AnalyticsService.getAgencySummary(agencyEcom.id, 7);
  // Weighted ROAS = (4000 + 6000) / (1000 + 3000) = 2.5 (NOT avg of 4.0 and 2.0 = 3.0!)
  assert.equal(ecomSummary.roas, 2.5);
  assert.equal(ecomSummary.cpa, 4000 / 30);
  assert.equal(ecomSummary.byPlatform.length, 2);
  assert.match(ecomSummary.attributionNotice, /not deduplicated/i);
});

test("P1.2.1 InsightService refuses to fabricate mock insights when AI is disabled or data is missing", async () => {
  const { prisma } = prismaModule;
  const agencyOff = await prisma.agency.create({ data: { name: "AI Off", aiEnabled: false } });
  const clientOff = await prisma.client.create({
    data: { name: "Client Off", agencyId: agencyOff.id },
  });

  await assert.rejects(
    () => insightModule.InsightService.generateForClient(clientOff.id, "OPTIMIZATION_OPPORTUNITY"),
    /disabled/i
  );

  const agencyEmpty = await prisma.agency.create({ data: { name: "AI Empty", aiEnabled: true } });
  const clientEmpty = await prisma.client.create({
    data: { name: "Client Empty", agencyId: agencyEmpty.id },
  });

  await assert.rejects(
    () =>
      insightModule.InsightService.generateForClient(clientEmpty.id, "OPTIMIZATION_OPPORTUNITY"),
    /insufficient campaign data/i
  );

  // Even with metric rows, if no enabled AIProvider exists, it must throw and save 0 insights
  await prisma.campaignMetric.create({
    data: {
      clientId: clientEmpty.id,
      platform: "GOOGLE",
      campaignId: "g-1",
      date: new Date(),
      spend: 500,
      impressions: 1000,
      clicks: 50,
      conversions: 2,
    },
  });
  await prisma.aIProvider.deleteMany({});

  await assert.rejects(
    () =>
      insightModule.InsightService.generateForClient(clientEmpty.id, "OPTIMIZATION_OPPORTUNITY"),
    /no ai provider/i
  );

  const count = await prisma.insight.count({ where: { clientId: clientEmpty.id } });
  assert.equal(count, 0);
});
