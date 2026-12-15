import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import test, { after, before } from "node:test";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-tier3a-"));
const dbPath = path.join(tmpDir, "test.db");

process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, "/")}`;
process.env.NEXTAUTH_SECRET = "test-nextauth-secret-32-chars-minimum";
process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-32-chars-min";
process.env.CRON_SECRET = "super-secret-cron-token-for-tests";
process.env.GOOGLE_CLIENT_ID = "test-google-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-google-client-secret";
process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/integrations/google-ads/callback";
process.env.META_APP_ID = "test-meta-app-id";
process.env.META_APP_SECRET = "test-meta-app-secret";
delete process.env.TURSO_DATABASE_URL;

execSync("npx prisma db push --skip-generate --accept-data-loss", {
  cwd: process.cwd(),
  env: { ...process.env },
  stdio: "pipe",
});

let prismaModule: typeof import("@/lib/prisma");
let billingModule: typeof import("@/lib/services/billing");
let providerAuthModule: typeof import("@/lib/services/provider-auth");
let syncModule: typeof import("@/lib/services/sync");
let reportModule: typeof import("@/lib/services/report");
let usageModule: typeof import("@/lib/services/usage");
let routerModule: typeof import("@/lib/services/ai/router");
let quotaModule: typeof import("@/lib/services/quotas");

before(async () => {
  await import("@/lib/env");
  prismaModule = await import("@/lib/prisma");
  billingModule = await import("@/lib/services/billing");
  providerAuthModule = await import("@/lib/services/provider-auth");
  syncModule = await import("@/lib/services/sync");
  reportModule = await import("@/lib/services/report");
  usageModule = await import("@/lib/services/usage");
  routerModule = await import("@/lib/services/ai/router");
  quotaModule = await import("@/lib/services/quotas");
});

after(async () => {
  await prismaModule?.prisma.$disconnect();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows handle release
  }
});

test("P2.1 Billing GST math, Razorpay webhook signature verification, and invoice lifecycle", async () => {
  const gst = billingModule.computeIndianGst(1499);
  assert.equal(gst.baseAmountInr, 1499);
  assert.equal(gst.gstAmountInr, 269.82);
  assert.equal(gst.totalInr, 1768.82);

  const secret = "razorpay-webhook-secret-123";
  const body = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_123", order_id: "order_123" } } },
  });
  const validSig = createHmac("sha256", secret).update(body).digest("hex");
  assert.equal(billingModule.verifyRazorpayWebhookSignature(body, validSig, secret), true);
  assert.equal(billingModule.verifyRazorpayWebhookSignature(body, "bad-sig", secret), false);

  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Billing Agency", plan: "STARTER" } });
  await prisma.billingInvoice.create({
    data: {
      agencyId: agency.id,
      invoiceNumber: "INV-TEST-001",
      planTier: "GROWTH",
      amountInr: 2999,
      gstAmountInr: 539.82,
      totalInr: 3538.82,
      status: "OPEN",
      providerOrderId: "order_123",
    },
  });

  const applied = await billingModule.BillingService.applyWebhookEvent(JSON.parse(body));
  assert.equal(applied.handled, true);
  assert.equal(applied.action, "activated");

  const updatedAgency = await prisma.agency.findUnique({ where: { id: agency.id } });
  assert.equal(updatedAgency?.plan, "GROWTH");
  assert.equal(updatedAgency?.billingStatus, "ACTIVE");
});

test("P0.3.3 ProviderAuthorization + AdAccountLink validates accounts server-side and isolates disconnects", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "OAuth Agency" } });
  const client1 = await prisma.client.create({ data: { name: "Client 1", agencyId: agency.id } });
  const client2 = await prisma.client.create({ data: { name: "Client 2", agencyId: agency.id } });

  const authRow = await prisma.providerAuthorization.create({
    data: {
      agencyId: agency.id,
      provider: "GOOGLE",
      authorizedByUserId: "admin-1",
      accessToken: "valid-google-token",
      refreshToken: "valid-google-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      status: "ACTIVE",
    },
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("listAccessibleCustomers")) {
      return new Response(JSON.stringify({ resourceNames: ["customers/1000"] }), { status: 200 });
    }
    return new Response(
      JSON.stringify([
        {
          results: [
            {
              customerClient: {
                id: "1000",
                descriptiveName: "Agency MCC",
                manager: true,
                currencyCode: "INR",
                timeZone: "Asia/Kolkata",
              },
            },
            {
              customerClient: {
                id: "2001",
                descriptiveName: "Client One Ads",
                manager: false,
                currencyCode: "INR",
                timeZone: "Asia/Kolkata",
              },
            },
            {
              customerClient: {
                id: "2002",
                descriptiveName: "Client Two Ads",
                manager: false,
                currencyCode: "INR",
                timeZone: "Asia/Kolkata",
              },
            },
          ],
        },
      ]),
      { status: 200 }
    );
  }) as typeof fetch;

  try {
    // Reject unauthorized account ID submitted manually
    await assert.rejects(
      () =>
        providerAuthModule.ProviderAuthService.linkAdAccountToClient({
          agencyId: agency.id,
          clientId: client1.id,
          authorizationId: authRow.id,
          externalAccountId: "999999",
        }),
      /not accessible/i
    );

    // Link two clients under one shared agency authorization with MCC loginCustomerId
    const link1 = await providerAuthModule.ProviderAuthService.linkAdAccountToClient({
      agencyId: agency.id,
      clientId: client1.id,
      authorizationId: authRow.id,
      externalAccountId: "2001",
    });
    const link2 = await providerAuthModule.ProviderAuthService.linkAdAccountToClient({
      agencyId: agency.id,
      clientId: client2.id,
      authorizationId: authRow.id,
      externalAccountId: "2002",
    });

    assert.equal(link1.loginCustomerId, "1000");
    assert.equal(link2.loginCustomerId, "1000");

    // Disconnecting link1 keeps authRow and link2 intact
    const removed = await providerAuthModule.ProviderAuthService.disconnectClientLink(
      agency.id,
      link1.id
    );
    assert.equal(removed, true);
    const remaining = await prisma.adAccountLink.findUnique({ where: { id: link2.id } });
    assert.ok(remaining);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P0.3.5 On-demand Google refresh uses concurrency lock and fails fast on 403 permission errors", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Refresh Agency" } });
  const client = await prisma.client.create({ data: { name: "Refresh Client", agencyId: agency.id } });

  const authRow = await prisma.providerAuthorization.create({
    data: {
      agencyId: agency.id,
      provider: "GOOGLE",
      authorizedByUserId: "admin-1",
      accessToken: "expired-access-token",
      refreshToken: "valid-refresh-token",
      accessTokenExpiresAt: new Date(Date.now() - 60_000),
      status: "ACTIVE",
    },
  });

  await prisma.adAccountLink.create({
    data: {
      agencyId: agency.id,
      clientId: client.id,
      authorizationId: authRow.id,
      provider: "GOOGLE",
      externalAccountId: "3001",
      loginCustomerId: "1000",
      status: "CONNECTED",
    },
  });

  let refreshCalls = 0;
  let metricsCalls = 0;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return new Response(
        JSON.stringify({ access_token: "fresh-access-token", expires_in: 3600, token_type: "Bearer" }),
        { status: 200 }
      );
    }
    metricsCalls += 1;
    return new Response(JSON.stringify({ error: "PERMISSION_DENIED" }), { status: 403 });
  }) as typeof fetch;

  try {
    // Concurrent ensureValidGoogleToken calls share ONE refresh call via lock
    const [t1, t2] = await Promise.all([
      providerAuthModule.ProviderAuthService.ensureValidGoogleToken(authRow.id),
      providerAuthModule.ProviderAuthService.ensureValidGoogleToken(authRow.id),
    ]);
    assert.equal(t1, "fresh-access-token");
    assert.equal(t2, "fresh-access-token");
    assert.equal(refreshCalls, 1);

    // Sync fails fast on 403 (1 attempt, NOT 3!) and marks link ACCESS_DENIED
    const summary = await syncModule.SyncService.syncClient(client.id);
    assert.equal(summary.google.success, false);
    assert.equal(summary.google.status, "ACCESS_DENIED");
    assert.equal(metricsCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P1.3.2 Report delivery enforces approval gate and idempotency across retries", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Delivery Agency" } });
  const client = await prisma.client.create({
    data: {
      name: "Client Delivery",
      agencyId: agency.id,
      reportRecipients: "owner@client.in, manager@client.in",
      autoSendReports: false,
    },
  });

  const draft = await reportModule.ReportService.generateForClient(client.id, 7);
  assert.equal(draft.status, "DRAFT");

  // Unapproved DRAFT cannot be sent
  await assert.rejects(() => reportModule.ReportService.deliverReport(draft.id), /approved/i);

  // Approve report
  await reportModule.ReportService.approveReport(draft.id, {
    userId: "admin-1",
    agencyId: agency.id,
    isSuperAdmin: false,
  });

  const sentTo: string[] = [];
  const fakeMailer = async ({ to }: { to: string; subject: string; html: string }) => {
    sentTo.push(to);
  };

  // First send delivers to both recipients
  const first = await reportModule.ReportService.deliverReport(draft.id, { sendFn: fakeMailer });
  assert.equal(first.sent, 2);
  assert.equal(first.skippedAlreadySent, 0);

  // Second send for same period is 100% idempotent (0 duplicate emails!)
  const second = await reportModule.ReportService.deliverReport(draft.id, { sendFn: fakeMailer });
  assert.equal(second.sent, 0);
  assert.equal(second.skippedAlreadySent, 2);
  assert.equal(sentTo.length, 2);

  const updatedReport = await prisma.report.findUnique({ where: { id: draft.id } });
  assert.equal(updatedReport?.status, "SENT");
  assert.ok(updatedReport?.sentAt instanceof Date);
});

test("P3.1.1, P3.1.2, P3.2.1 Usage telemetry, TTL response cache, and fail-closed tenant quotas", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({
    data: { name: "Quota Agency", plan: "STARTER", monthlyCogsAlertInr: 10 },
  });

  // Fail-closed defaults apply even when PricingPlan table is empty
  await prisma.pricingPlan.deleteMany({});
  const limits = await quotaModule.QuotaService.getEffectiveLimits(agency.id);
  assert.equal(limits.source, "fail_closed_default");
  assert.equal(limits.clientLimit, 5);
  assert.equal(limits.aiCredits, 50);

  // Cache miss runs compute once, cache hit returns cached payload with 0 cost
  let computeCount = 0;
  const firstRun = await routerModule.runWithResponseCache({
    agencyId: agency.id,
    workflowType: "research",
    cacheInput: { topic: "pune-edtech-keywords" },
    compute: async () => {
      computeCount += 1;
      return {
        data: { summary: "Sourced brief" },
        provider: "GOOGLE_GEMINI",
        model: "gemini-2.5-pro",
        inputTokens: 8000,
        outputTokens: 1500,
        externalApiCalls: 3,
      };
    },
  });
  assert.equal(firstRun.cacheHit, false);
  assert.equal(computeCount, 1);

  const secondRun = await routerModule.runWithResponseCache({
    agencyId: agency.id,
    workflowType: "research",
    cacheInput: { topic: "pune-edtech-keywords" },
    compute: async () => {
      computeCount += 1;
      return { data: { summary: "Should not run" } };
    },
  });
  assert.equal(secondRun.cacheHit, true);
  assert.equal(computeCount, 1);

  // Operator quota override lowers aiCredits to 5; reserving 4 more should fail with 402
  await prisma.quotaOverride.create({
    data: { agencyId: agency.id, aiCredits: 5, reason: "Pilot cap" },
  });

  const denied = await quotaModule.QuotaService.reserveAiCredits({
    agencyId: agency.id,
    workflowType: "research",
    creditUnits: 3,
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.status, 402);

  // Admin unit economics reports agency cost and workflow totals
  const econ = await usageModule.UsageService.getAdminUnitEconomics(30);
  const row = econ.perAgency.find((a) => a.agencyId === agency.id);
  assert.ok(row);
  assert.ok(row.estimatedCostInr > 0);
  assert.equal(econ.perWorkflow.some((w) => w.workflowType === "research"), true);
});
