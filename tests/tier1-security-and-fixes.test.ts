import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import test, { after, before } from "node:test";
import type { NextRequest } from "next/server";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-tier1-"));
const dbPath = path.join(tmpDir, "test.db");

process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, "/")}`;
process.env.NEXTAUTH_SECRET = "test-nextauth-secret-32-chars-minimum";
process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-32-chars-min";
process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-dev-token";
process.env.CRON_SECRET = "super-secret-cron-token-for-tests";
delete process.env.TURSO_DATABASE_URL;

// Push schema to disposable SQLite DB before importing prisma
execSync("npx prisma db push --skip-generate --accept-data-loss", {
  cwd: process.cwd(),
  env: { ...process.env },
  stdio: "pipe",
});

let prismaModule: typeof import("@/lib/prisma");
let clientServiceModule: typeof import("@/lib/services/client");
let invitationServiceModule: typeof import("@/lib/services/invitations");
let aiProviderServiceModule: typeof import("@/lib/services/ai-provider");
let insightServiceModule: typeof import("@/lib/services/insight");
let reportServiceModule: typeof import("@/lib/services/report");
let credentialServiceModule: typeof import("@/lib/services/credentials");
let syncServiceModule: typeof import("@/lib/services/sync");
let reportTemplateModule: typeof import("@/lib/reports/template");
let authConfigModule: typeof import("@/auth.config");
let cronAuthModule: typeof import("@/lib/security/cron-auth");
let rateLimitModule: typeof import("@/lib/security/rate-limit");

before(async () => {
  prismaModule = await import("@/lib/prisma");
  clientServiceModule = await import("@/lib/services/client");
  invitationServiceModule = await import("@/lib/services/invitations");
  aiProviderServiceModule = await import("@/lib/services/ai-provider");
  insightServiceModule = await import("@/lib/services/insight");
  reportServiceModule = await import("@/lib/services/report");
  credentialServiceModule = await import("@/lib/services/credentials");
  syncServiceModule = await import("@/lib/services/sync");
  reportTemplateModule = await import("@/lib/reports/template");
  authConfigModule = await import("@/auth.config");
  cronAuthModule = await import("@/lib/security/cron-auth");
  rateLimitModule = await import("@/lib/security/rate-limit");
});

after(async () => {
  await prismaModule?.prisma.$disconnect();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may briefly retain SQLite handle after disconnect
  }
});

test("P0.1.3 settings client component does not import server services or Prisma", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "app/(protected)/dashboard/settings/client-page.tsx"),
    "utf8"
  );
  assert.doesNotMatch(source, /@\/lib\/services\//);
  assert.doesNotMatch(source, /@\/lib\/prisma/);
  assert.match(source, /fetch\(["']\/api\/agency\/me["']/);
});

test("P0.1.4 authConfig Edge callbacks propagate super-admin and agency claims", async () => {
  const jwtCb = authConfigModule.authConfig.callbacks.jwt;
  const sessionCb = authConfigModule.authConfig.callbacks.session;
  assert.equal(typeof jwtCb, "function");
  assert.equal(typeof sessionCb, "function");

  const token = await jwtCb({
    token: {},
    user: {
      id: "u1",
      email: "admin@example.com",
      role: "SUPER_ADMIN",
      isSuperAdmin: true,
      agencyId: "a1",
    },
    account: null,
  } as Parameters<typeof jwtCb>[0]);

  assert.equal(token?.isSuperAdmin, true);
  assert.equal(token?.role, "SUPER_ADMIN");
  assert.equal(token?.agencyId, "a1");

  const session = await sessionCb({
    session: { user: { email: "admin@example.com" }, expires: new Date().toISOString() },
    token: token!,
  } as Parameters<typeof sessionCb>[0]);

  assert.equal(session.user.isSuperAdmin, true);
  assert.equal(session.user.role, "SUPER_ADMIN");
  assert.equal(session.user.agencyId, "a1");
});

test("P0.2.2 renderReportHtml escapes HTML injection payloads", () => {
  const html = reportTemplateModule.renderReportHtml({
    clientName: `<script>alert("xss")</script> & 'Co'`,
    title: `<b>Custom</b>`,
    periodStart: new Date("2026-12-01T00:00:00Z"),
    periodEnd: new Date("2026-12-08T00:00:00Z"),
    summary: `<img src=x onerror=alert(1)>`,
    metrics: [
      {
        platform: `GOOGLE"><svg onload=alert(2)>`,
        spend: 1200,
        impressions: 1000,
        clicks: 50,
        conversions: 4,
      },
    ],
  });

  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img src=x/i);
  assert.doesNotMatch(html, /<svg onload/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt; &amp; &#39;Co&#39;/);
});

test("P0.1.1 cross-agency InsightService.updateStatus performs zero DB writes", async () => {
  const { prisma } = prismaModule;
  const agencyA = await prisma.agency.create({ data: { name: "Agency A" } });
  const agencyB = await prisma.agency.create({ data: { name: "Agency B" } });
  const clientA = await prisma.client.create({ data: { name: "Client A", agencyId: agencyA.id } });
  const insightA = await prisma.insight.create({
    data: {
      clientId: clientA.id,
      type: "OPTIMIZATION_OPPORTUNITY",
      status: "PENDING",
      payload: { title: "Test Insight", summary: "Details" },
      impactScore: 80,
    },
  });

  const denied = await insightServiceModule.InsightService.updateStatus(insightA.id, "RESOLVED", {
    agencyId: agencyB.id,
    isSuperAdmin: false,
  });
  assert.equal(denied, null);

  const unchanged = await prisma.insight.findUnique({ where: { id: insightA.id } });
  assert.equal(unchanged?.status, "PENDING");
  assert.equal(unchanged?.resolvedAt, null);

  const allowed = await insightServiceModule.InsightService.updateStatus(insightA.id, "RESOLVED", {
    agencyId: agencyA.id,
    isSuperAdmin: false,
  });
  assert.equal(allowed?.status, "RESOLVED");
  assert.ok(allowed?.resolvedAt instanceof Date);
});

test("P1.3.1 ReportService returns client info and dynamic period labels", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Report Agency" } });
  const client = await prisma.client.create({ data: { name: "Acme Ads", agencyId: agency.id } });

  const report30 = await reportServiceModule.ReportService.generateForClient(client.id, 30);
  assert.equal(report30.client.id, client.id);
  assert.equal(report30.client.name, "Acme Ads");
  assert.match(report30.summary, /last 30 days/);
  assert.match(report30.reportHtml, /Monthly performance report: Acme Ads/);

  const report14 = await reportServiceModule.ReportService.generateForClient(client.id, 14);
  assert.match(report14.summary, /last 14 days/);
  assert.match(report14.reportHtml, /14-day performance report: Acme Ads/);
});

test("P0.2.1 and P0.3.1 strip secrets from DTOs while decrypting tokens for SyncService", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Secret Agency" } });
  const client = await prisma.client.create({ data: { name: "Secret Client", agencyId: agency.id } });

  await prisma.googleAccount.create({
    data: {
      clientId: client.id,
      customerId: "1234567890",
      accessToken: "plain-google-access-token",
      refreshToken: "plain-google-refresh-token",
      tokenExpiry: new Date(Date.now() + 3600_000),
    },
  });

  await invitationServiceModule.InvitationService.create({
    email: "member@example.com",
    role: "MEMBER",
    agencyId: agency.id,
  });

  const provider = await aiProviderServiceModule.AIProviderService.create({
    name: "Test Provider",
    provider: "OPENAI",
    apiKey: "sk-super-secret-key",
    priority: 1,
    isEnabled: true,
  });

  const clientDto = await clientServiceModule.ClientService.getById(client.id);
  const clientJson = JSON.stringify(clientDto);
  assert.ok(!clientJson.includes("accessToken"));
  assert.ok(!clientJson.includes("refreshToken"));
  assert.ok(!clientJson.includes("plain-google-access-token"));

  const invitations = await invitationServiceModule.InvitationService.listByAgency(agency.id);
  assert.ok(!JSON.stringify(invitations).includes('"token"'));

  const providers = await aiProviderServiceModule.AIProviderService.list();
  assert.ok(!JSON.stringify(provider).includes("apiKey"));
  assert.ok(!JSON.stringify(providers).includes("apiKey"));
  assert.ok(!JSON.stringify(providers).includes("sk-super-secret-key"));

  // Server-only credential service returns plaintext decrypted token
  const creds = await credentialServiceModule.CredentialService.getClientSyncCredentials(client.id);
  assert.equal(creds?.googleAccount?.accessToken, "plain-google-access-token");
  assert.equal(creds?.googleAccount?.refreshToken, "plain-google-refresh-token");

  // Nested Prisma include also decrypts without leaving enc:v1:
  const nestedClient = await prisma.client.findUnique({
    where: { id: client.id },
    include: { googleAccount: true },
  });
  assert.equal(nestedClient?.googleAccount?.accessToken, "plain-google-access-token");

  // SyncService sends plaintext Bearer token to upstream fetch
  const seenAuthHeaders: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string> | undefined;
    if (headers?.Authorization) {
      seenAuthHeaders.push(headers.Authorization);
    }
    return new Response(JSON.stringify([{ results: [] }]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const summary = await syncServiceModule.SyncService.syncClient(client.id);
    assert.equal(summary.google.attempted, true);
    assert.equal(summary.google.success, true);
    assert.equal(seenAuthHeaders.length, 1);
    assert.equal(seenAuthHeaders[0], "Bearer plain-google-access-token");
    assert.ok(!seenAuthHeaders[0].includes("enc:v1:"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P0.2.3 timing-safe cron authorization and rate limiter", () => {
  const makeReq = (authHeader?: string) =>
    ({
      headers: new Headers(authHeader ? { authorization: authHeader } : {}),
    }) as unknown as NextRequest;

  assert.equal(cronAuthModule.verifyCronAuthorization(makeReq()).status, 401);
  assert.equal(cronAuthModule.verifyCronAuthorization(makeReq("Bearer wrong-secret")).status, 401);
  assert.equal(
    cronAuthModule.verifyCronAuthorization(makeReq("Bearer super-secret-cron-token-for-tests")).ok,
    true
  );

  const key = `test-rate-${Date.now()}`;
  assert.equal(rateLimitModule.checkRateLimit(key, 2, 60_000).allowed, true);
  assert.equal(rateLimitModule.checkRateLimit(key, 2, 60_000).allowed, true);
  const blocked = rateLimitModule.checkRateLimit(key, 2, 60_000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  rateLimitModule.resetRateLimit(key);
  assert.equal(rateLimitModule.checkRateLimit(key, 2, 60_000).allowed, true);
});
