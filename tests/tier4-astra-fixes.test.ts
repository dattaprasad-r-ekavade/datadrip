import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execSync } from "node:child_process";
import { NextRequest } from "next/server";
import { createClient } from "@libsql/client";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-t4-astra-"));
const dbPath = path.join(tempDir, "test.db");
const dbUrl = `file:${dbPath.replace(/\\/g, "/")}`;

process.env.DATABASE_URL = dbUrl;
process.env.AUTH_SECRET = "test-secret-for-tier4-astra-fixes-minimum-32-chars!!";
process.env.AUTH_URL = "http://localhost:3000";
process.env.CRON_SECRET = "test-cron-secret-tier4-astra-1234";

let prisma: typeof import("@/lib/prisma").prisma;
let mcpCreds: typeof import("@/lib/security/mcp-credentials");
let mcpClient: typeof import("@/lib/mcp/client");
let mcpAuth: typeof import("@/lib/mcp/server-auth");
let mcpRoute: typeof import("@/app/api/mcp/route");
let quotaModule: typeof import("@/lib/services/quotas");
let keywordModule: typeof import("@/lib/services/keywords");
let researchModule: typeof import("@/lib/services/research");
let tursoRunner: typeof import("@/scripts/run-turso-migration");

before(async () => {
  execSync("npx prisma migrate deploy", {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: "pipe",
  });

  ({ prisma } = await import("@/lib/prisma"));
  mcpCreds = await import("@/lib/security/mcp-credentials");
  mcpClient = await import("@/lib/mcp/client");
  mcpAuth = await import("@/lib/mcp/server-auth");
  mcpRoute = await import("@/app/api/mcp/route");
  quotaModule = await import("@/lib/services/quotas");
  keywordModule = await import("@/lib/services/keywords");
  researchModule = await import("@/lib/services/research");
  tursoRunner = await import("@/scripts/run-turso-migration");
});

after(async () => {
  await prisma?.$disconnect();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows SQLite handle release race
  }
});

test("H1: Origin-bound encrypted credentials reject mismatched connection origins", () => {
  const encrypted = mcpCreds.McpCredentialRepository.encryptForStorage(
    { bearerToken: "secret-abc" },
    "https://crm-a.example.com"
  );
  assert.ok(encrypted);

  const ok = mcpCreds.McpCredentialRepository.decryptStoredAuthConfig(
    encrypted,
    "https://crm-a.example.com"
  );
  assert.equal(ok?.bearerToken, "secret-abc");

  assert.throws(
    () =>
      mcpCreds.McpCredentialRepository.decryptStoredAuthConfig(
        encrypted,
        "https://crm-evil.example.com"
      ),
    /do not match connection origin/i
  );
});

test("H2 + M1: Draft-only MCP grant cannot list or read resources; _meta.protocolVersion mismatch rejected", async () => {
  const agency = await prisma.agency.create({ data: { name: "Resource Scope Agency" } });
  const user = await prisma.user.create({
    data: { email: "res-scope@test.in", role: "ADMIN", agencyId: agency.id },
  });
  const client = await prisma.client.create({
    data: { agencyId: agency.id, name: "Scoped Client" },
  });

  // Grant ONLY draft_ad_copy (NO list_clients / get_campaign_metrics)
  const draftOnly = await mcpAuth.createMcpApiToken({
    agencyId: agency.id,
    createdByUserId: user.id,
    name: "Draft Only Token",
    clientScopeMode: "RESTRICTED",
    allowedClientIds: [client.id],
    allowedTools: ["draft_ad_copy"],
  });

  const listResourcesRes = await mcpRoute.POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${draftOnly.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/list", params: {} }),
    })
  );
  assert.equal(listResourcesRes.status, 403);

  const readResourceRes = await mcpRoute.POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${draftOnly.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "resources/read",
        params: { uri: `superadverts://clients/${client.id}/summary` },
      }),
    })
  );
  assert.equal(readResourceRes.status, 403);

  // M1: _meta.protocolVersion mismatch with MCP-Protocol-Version header returns 400 -32020
  const mismatchRes = await mcpRoute.POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${draftOnly.token}`,
        "content-type": "application/json",
        "mcp-protocol-version": "2026-07-28",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "ping",
        params: { _meta: { protocolVersion: "2025-11-25" } },
      }),
    })
  );
  assert.equal(mismatchRes.status, 400);
  const mismatchJson = await mismatchRes.json();
  assert.equal(mismatchJson.error.code, -32020);
});

test("H3 + M9: OAuth rejects unregistered redirects, intersects scopes, and derives returned scope from approved tools", async () => {
  assert.throws(
    () => mcpAuth.validateOAuthRedirectUri("http://evil.example.com/cb"),
    /loopback/i
  );
  assert.throws(
    () => mcpAuth.validateOAuthRedirectUri("https://unregistered.example.com/cb"),
    /not registered/i
  );
  // Loopback HTTP is permitted per RFC 9700
  const okLoopback = mcpAuth.validateOAuthRedirectUri("http://127.0.0.1:8787/callback");
  assert.equal(okLoopback.hostname, "127.0.0.1");

  // M9: Requested scope restricts approved tools & returned scope matches approved tools only
  const agency = await prisma.agency.create({ data: { name: "OAuth Scope Agency" } });
  const user = await prisma.user.create({
    data: { email: "oauth-scope@test.in", role: "ADMIN", agencyId: agency.id },
  });
  const issued = await mcpAuth.createOAuthAuthorizationCode({
    agencyId: agency.id,
    userId: user.id,
    clientIdParam: "cli-client",
    redirectUri: "http://127.0.0.1:8787/callback",
    codeChallenge: "a".repeat(43),
    codeChallengeMethod: "S256",
    resource: "http://localhost:3000/api/mcp",
    scope: "list_clients",
    clientScopeMode: "ALL_IN_AGENCY",
    allowedTools: ["list_clients", "draft_ad_copy"],
  });
  assert.equal(issued.scope, "list_clients");
});

test("H4 + M5: Billing operationId includes clientId and RELEASED operationId can be retried cleanly", async () => {
  const agency = await prisma.agency.create({ data: { name: "Retry Op Agency" } });
  const opId = `mcp:${agency.id}:grant1:client1:draft_ad_copy:key-1`;

  const first = await quotaModule.QuotaService.reserveAiCredits({
    agencyId: agency.id,
    clientId: "client1",
    workflowType: "copywriting",
    creditUnits: 1,
    operationId: opId,
  });
  assert.equal(first.allowed, true);
  assert.ok(first.reservationId);

  await quotaModule.QuotaService.releaseReservation(first.reservationId);

  // M5: Re-reserving the same operationId after RELEASED must transition back to RESERVED without unique conflict
  const retry = await quotaModule.QuotaService.reserveAiCredits({
    agencyId: agency.id,
    clientId: "client1",
    workflowType: "copywriting",
    creditUnits: 1,
    operationId: opId,
  });
  assert.equal(retry.allowed, true);
  assert.equal(retry.reservationId, first.reservationId);

  const row = await prisma.usageEvent.findUnique({ where: { id: retry.reservationId } });
  assert.equal(row?.reservationStatus, "RESERVED");
  assert.equal(row?.creditUnits, 1);
});

test("M3 + M8: Strict JSON-RPC id correlation rejects mismatched SSE ids; isError:true degrades cleanly", async () => {
  const mismatchedSse = [
    'data: {"jsonrpc":"2.0","id":"wrong-id","result":{"ok":true}}\n\n',
  ].join("");
  assert.throws(
    () => mcpClient.parseSseJsonRpcResponse(mismatchedSse, "expected-id"),
    /matching id/i
  );

  // Spin up mock server returning isError: true
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: string | number };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: parsed.id,
          result: {
            isError: true,
            content: [{ type: "text", text: "Upstream CRM token expired" }],
          },
        })
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;

  try {
    const agency = await prisma.agency.create({ data: { name: "Tool Error Agency" } });
    const client = await prisma.client.create({
      data: { agencyId: agency.id, name: "Tool Error Client" },
    });
    const conn = await prisma.mcpConnection.create({
      data: {
        agencyId: agency.id,
        name: "Mock Error CRM",
        serverUrl: `http://127.0.0.1:${port}/mcp`,
        serverOrigin: `http://127.0.0.1:${port}`,
        allowedTools: ["get_qualified_leads"],
        toolClassifications: { get_qualified_leads: "READ" },
        status: "ACTIVE",
      },
    });
    await prisma.mcpClientBinding.create({
      data: {
        agencyId: agency.id,
        connectionId: conn.id,
        clientId: client.id,
        enabledTools: ["get_qualified_leads"],
      },
    });

    const safeRes = await mcpClient.McpClientRuntime.safeCallReadOnlyTool({
      connectionId: conn.id,
      agencyId: agency.id,
      clientId: client.id,
      toolName: "get_qualified_leads",
      transportOptions: { allowHttpForTests: true, allowedPorts: [port] },
    });
    assert.equal(safeRes.ok, false);
    assert.equal(safeRes.degraded, true);
    assert.match(safeRes.error, /Upstream CRM token expired/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("H7 + M4 + M7 + L2: BigInt micros > 2147.48, daily search-term aggregation, leading-whitespace CSV formula guard, and sync research reservation finalization", async () => {
  // L2: Leading whitespace/newline before formula markers must be neutralized
  assert.equal(keywordModule.sanitizeCsvFormulaCell("  =SUM(A1:A2)"), `"'  =SUM(A1:A2)"`);
  assert.equal(keywordModule.sanitizeCsvFormulaCell("\n+1+1"), `"'\n+1+1"`);

  // H7 + M7: Large spend > ₹2,147.48 (e.g. ₹25,000 = 25_000_000_000 micros) aggregated across multiple days
  const agency = await prisma.agency.create({ data: { name: "BigInt Keyword Agency" } });
  const client = await prisma.client.create({
    data: { agencyId: agency.id, name: "Big Spend Client" },
  });

  const mockFetch = (async () =>
    new Response(
      JSON.stringify([
        {
          results: [
            {
              campaign: { name: "Search - India" },
              adGroup: { name: "Core" },
              searchTermView: { searchTerm: "free pdf download" },
              segments: { date: "2026-12-09" },
              metrics: { impressions: "5000", clicks: "120", costMicros: "15000000000", conversions: "0" },
            },
            {
              campaign: { name: "Search - India" },
              adGroup: { name: "Core" },
              searchTermView: { searchTerm: "free pdf download" },
              segments: { date: "2026-12-10" },
              metrics: { impressions: "6000", clicks: "130", costMicros: "15000000000", conversions: "0" },
            },
          ],
        },
      ]),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )) as typeof fetch;

  const imported = await keywordModule.KeywordDiscoveryService.importGoogleSearchTerms({
    agencyId: agency.id,
    clientId: client.id,
    adAccountLinkId: "link-1",
    accessToken: "tok",
    customerId: "1234567890",
    fetchFn: mockFetch,
  });

  // Aggregated into 1 idea with cumulative 30,000,000,000 micros (₹30,000 — well above 32-bit Int max!)
  assert.equal(imported.ideaCount, 1);
  const clusters = await keywordModule.KeywordDiscoveryService.listClusters(agency.id, client.id);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].ideas[0].spendMicros, 30_000_000_000);
  assert.equal(clusters[0].ideas[0].spendMicrosRaw, "30000000000");
  assert.equal(clusters[0].ideas[0].clicks, 250);
  assert.equal(clusters[0].ideas[0].isNegativeCandidate, true);

  // M4: Synchronous research finalizes reservation
  const resQuota = await quotaModule.QuotaService.reserveAiCredits({
    agencyId: agency.id,
    clientId: client.id,
    workflowType: "research",
    creditUnits: 3,
  });
  await researchModule.ResearchService.runSourcedBrief({
    agencyId: agency.id,
    clientId: client.id,
    topic: "Competitor landing page",
    sourceUrls: ["https://example.com/offer"],
    useConnectors: false,
    reservationId: resQuota.reservationId,
    fetchFn: (async () =>
      new Response("<html><title>Offer</title><body>Free trial</body></html>", {
        status: 200,
      })) as typeof fetch,
  });
  const finalizedUsage = await prisma.usageEvent.findUnique({
    where: { id: resQuota.reservationId },
  });
  assert.equal(finalizedUsage?.reservationStatus, "FINALIZED");
  assert.equal(finalizedUsage?.externalApiCalls, 1);
});

test("H8: Incremental Turso runner baselines existing populated DB without running destructive PricingPlan rebuild", async () => {
  const existingDbPath = path.join(tempDir, "existing-populated.db");
  const client = createClient({ url: `file:${existingDbPath.replace(/\\/g, "/")}` });
  try {
    // Bootstrap complete schema (simulating an existing Turso DB predating _turso_migrations)
    const completeSql = fs.readFileSync(
      path.join(process.cwd(), "turso-complete-migration.sql"),
      "utf8"
    );
    await client.executeMultiple(completeSql);

    // Insert a custom PricingPlan whose name does not match its tier enum
    await client.execute(
      `INSERT INTO "PricingPlan" ("id","tier","name","priceMonthly","currency","billingInterval","isActive","createdAt","updatedAt") VALUES ('p-custom','SCALE','Founder Special Custom',4999,'INR','monthly',1,'2026-12-01T00:00:00.000+00:00','2026-12-01T00:00:00.000+00:00')`
    );

    const run1 = await tursoRunner.applyIncrementalMigrations(client);
    assert.equal(run1.applied.length, 0);
    assert.ok(run1.baselined.length >= 7);

    // Custom PricingPlan tier MUST remain untouched ('SCALE', not overwritten to 'STARTER')
    const planRes = await client.execute(`SELECT "tier" FROM "PricingPlan" WHERE "id" = 'p-custom'`);
    assert.equal(planRes.rows[0]?.tier, "SCALE");

    // Second run skips everything cleanly and validates checksums
    const run2 = await tursoRunner.applyIncrementalMigrations(client);
    assert.equal(run2.applied.length, 0);
    assert.equal(run2.baselined.length, 0);
    assert.equal(run2.skipped.length, run1.baselined.length);
  } finally {
    client.close();
  }
});
