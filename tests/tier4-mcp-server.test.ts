import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import test, { after, before } from "node:test";
import { NextRequest } from "next/server";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-tier4-mcp-"));
const dbPath = path.join(tmpDir, "test.db");

process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, "/")}`;
process.env.AUTH_URL = "http://localhost:3000";
process.env.NEXTAUTH_URL = "http://localhost:3000";
process.env.NEXTAUTH_SECRET = "test-nextauth-secret-32-chars-minimum";
process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-32-chars-min";
process.env.MCP_ALLOWED_ORIGINS = "https://claude.ai";
delete process.env.TURSO_DATABASE_URL;

execSync("npx prisma db push --skip-generate --accept-data-loss", {
  cwd: process.cwd(),
  env: { ...process.env },
  stdio: "pipe",
});

let prismaModule: typeof import("@/lib/prisma");
let serverAuthModule: typeof import("@/lib/mcp/server-auth");
let mcpRouteModule: typeof import("@/app/api/mcp/route");
let oauthTokenRouteModule: typeof import("@/app/api/mcp/oauth/token/route");
let protectedResourceRouteModule: typeof import("@/app/.well-known/oauth-protected-resource/route");
let authServerRouteModule: typeof import("@/app/.well-known/oauth-authorization-server/route");
let jobsModule: typeof import("@/lib/services/jobs");

before(async () => {
  await import("@/lib/env");
  prismaModule = await import("@/lib/prisma");
  serverAuthModule = await import("@/lib/mcp/server-auth");
  mcpRouteModule = await import("@/app/api/mcp/route");
  oauthTokenRouteModule = await import("@/app/api/mcp/oauth/token/route");
  protectedResourceRouteModule = await import(
    "@/app/.well-known/oauth-protected-resource/route"
  );
  authServerRouteModule = await import(
    "@/app/.well-known/oauth-authorization-server/route"
  );
  jobsModule = await import("@/lib/services/jobs");
});

after(async () => {
  await prismaModule?.prisma.$disconnect();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows handle release
  }
});

function makeMcpRequest(options: {
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  method?: string;
}) {
  const headers = new Headers(options.headers ?? {});
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  if (options.token) {
    headers.set("authorization", `Bearer ${options.token}`);
  }
  return new NextRequest("http://localhost:3000/api/mcp", {
    method: options.method ?? "POST",
    headers,
    body:
      options.method === "GET"
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body ?? {}),
  });
}

test("P4.5.1 MCP 2026-07-28 protocol dispatch, legacy 2025-11-25, metadata mismatches, SSE, 405, and Origin validation", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Protocol Agency" } });
  const user = await prisma.user.create({
    data: {
      email: "proto-admin@example.com",
      role: "ADMIN",
      agencyId: agency.id,
    },
  });

  const { token } = await serverAuthModule.createMcpApiToken({
    agencyId: agency.id,
    createdByUserId: user.id,
    name: "Protocol Test Token",
    clientScopeMode: "ALL_IN_AGENCY",
    allowedTools: ["list_clients", "ping"],
  });

  // 405 Method Not Allowed on GET
  const getRes = await mcpRouteModule.GET();
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("allow"), "POST");

  // 401 without Bearer token includes RFC 9728 WWW-Authenticate
  const unauthRes = await mcpRouteModule.POST(
    makeMcpRequest({
      body: { jsonrpc: "2.0", id: 1, method: "server/discover" },
    })
  );
  assert.equal(unauthRes.status, 401);
  assert.match(
    unauthRes.headers.get("www-authenticate") ?? "",
    /^Bearer resource_metadata="http:\/\/localhost:3000\/\.well-known\/oauth-protected-resource"/
  );

  // Origin 403 rejection: opaque "null" and mismatched origin
  const nullOriginRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: { origin: "null" },
      body: { jsonrpc: "2.0", id: 1, method: "server/discover" },
    })
  );
  assert.equal(nullOriginRes.status, 403);

  const evilOriginRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: { origin: "https://evil.example.com" },
      body: { jsonrpc: "2.0", id: 1, method: "server/discover" },
    })
  );
  assert.equal(evilOriginRes.status, 403);

  // Allowed origin from MCP_ALLOWED_ORIGINS succeeds
  const allowedOriginRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: {
        origin: "https://claude.ai",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "server/discover",
      },
      body: { jsonrpc: "2.0", id: 1, method: "server/discover" },
    })
  );
  assert.equal(allowedOriginRes.status, 200);
  const discoverJson = await allowedOriginRes.json();
  assert.equal(discoverJson.result.protocolVersion, "2026-07-28");
  assert.equal(discoverJson.result.serverInfo.name, "superadverts-mcp");

  // Unsupported MCP-Protocol-Version -> HTTP 400 + JSON-RPC -32022
  const badVersionRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: { "mcp-protocol-version": "2099-01-01" },
      body: { jsonrpc: "2.0", id: 2, method: "ping" },
    })
  );
  assert.equal(badVersionRes.status, 400);
  const badVersionJson = await badVersionRes.json();
  assert.equal(badVersionJson.error.code, -32022);
  assert.deepEqual(badVersionJson.error.data.supportedVersions, [
    "2026-07-28",
    "2025-11-25",
  ]);

  // MCP-Method / MCP-Name mismatch -> HTTP 400 + JSON-RPC -32020
  const methodMismatchRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" },
      body: { jsonrpc: "2.0", id: 3, method: "ping" },
    })
  );
  assert.equal(methodMismatchRes.status, 400);
  const methodMismatchJson = await methodMismatchRes.json();
  assert.equal(methodMismatchJson.error.code, -32020);

  const nameMismatchRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: {
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "get_campaign_metrics",
      },
      body: {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "list_clients", arguments: {} },
      },
    })
  );
  assert.equal(nameMismatchRes.status, 400);
  const nameMismatchJson = await nameMismatchRes.json();
  assert.equal(nameMismatchJson.error.code, -32020);

  // Unknown RPC method -> HTTP 404 + JSON-RPC -32601
  const unknownMethodRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: { jsonrpc: "2.0", id: 5, method: "nonexistent/method" },
    })
  );
  assert.equal(unknownMethodRes.status, 404);
  const unknownMethodJson = await unknownMethodRes.json();
  assert.equal(unknownMethodJson.error.code, -32601);

  // Legacy 2025-11-25 initialize handshake + notifications/initialized -> 202 empty body
  const initRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: { "mcp-protocol-version": "2025-11-25" },
      body: {
        jsonrpc: "2.0",
        id: 6,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      },
    })
  );
  assert.equal(initRes.status, 200);
  const initJson = await initRes.json();
  assert.equal(initJson.result.protocolVersion, "2025-11-25");

  const notifRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: { "mcp-protocol-version": "2025-11-25" },
      body: { jsonrpc: "2.0", method: "notifications/initialized" },
    })
  );
  assert.equal(notifRes.status, 202);
  assert.equal(await notifRes.text(), "");

  // SSE framing when Accept: text/event-stream without application/json
  const sseRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      headers: { accept: "text/event-stream" },
      body: { jsonrpc: "2.0", id: 7, method: "ping" },
    })
  );
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("content-type") ?? "", /^text\/event-stream/);
  const sseText = await sseRes.text();
  assert.match(sseText, /^event: message\ndata: \{"jsonrpc":"2\.0","id":7,"result":\{\}\}\n\n$/);
});

test("P4.5.1 OAuth 2.1 PKCE S256 end-to-end flow and rejection of wrong verifier, replay, and wrong resource", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "OAuth MCP Agency" } });
  const user = await prisma.user.create({
    data: {
      email: "oauth-admin@example.com",
      role: "ADMIN",
      agencyId: agency.id,
    },
  });
  const client = await prisma.client.create({
    data: { name: "OAuth Client", agencyId: agency.id },
  });

  // Verify well-known metadata routes
  const prRes = await protectedResourceRouteModule.GET();
  assert.equal(prRes.status, 200);
  const prJson = await prRes.json();
  assert.equal(prJson.resource, "http://localhost:3000/api/mcp");
  assert.deepEqual(prJson.authorization_servers, ["http://localhost:3000"]);

  const asRes = await authServerRouteModule.GET();
  assert.equal(asRes.status, 200);
  const asJson = await asRes.json();
  assert.deepEqual(asJson.code_challenge_methods_supported, ["S256"]);
  assert.equal(asJson.token_endpoint, "http://localhost:3000/api/mcp/oauth/token");

  const codeVerifier = "superadverts_pkce_verifier_with_sufficient_entropy_123456";
  const codeChallenge = createHash("sha256")
    .update(codeVerifier, "ascii")
    .digest("base64url");
  process.env.MCP_OAUTH_ALLOWED_REDIRECT_ORIGINS = "https://claude.ai";
  const redirectUri = "https://claude.ai/api/mcp/auth_callback";
  const canonicalResource = "http://localhost:3000/api/mcp";

  const issued = await serverAuthModule.createOAuthAuthorizationCode({
    agencyId: agency.id,
    userId: user.id,
    clientIdParam: "claude-desktop",
    redirectUri,
    codeChallenge,
    codeChallengeMethod: "S256",
    resource: canonicalResource,
    clientScopeMode: "RESTRICTED",
    allowedClientIds: [client.id],
    allowedTools: ["list_clients", "get_campaign_metrics"],
  });

  // 1. Wrong code_verifier rejected
  const wrongVerifierReq = new NextRequest("http://localhost:3000/api/mcp/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: issued.code,
      code_verifier: "wrong_pkce_verifier_that_still_matches_length_requirement_1234",
      redirect_uri: redirectUri,
      resource: canonicalResource,
      client_id: "claude-desktop",
    }).toString(),
  });
  const wrongVerifierRes = await oauthTokenRouteModule.POST(wrongVerifierReq);
  assert.equal(wrongVerifierRes.status, 400);

  // 2. Wrong resource rejected
  const wrongResourceReq = new NextRequest("http://localhost:3000/api/mcp/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code: issued.code,
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
      resource: "https://evil.example.com/api/mcp",
      client_id: "claude-desktop",
    }),
  });
  const wrongResourceRes = await oauthTokenRouteModule.POST(wrongResourceReq);
  assert.equal(wrongResourceRes.status, 400);

  // 3. Valid exchange succeeds and returns sa_mcp_ Bearer token
  const validExchangeReq = new NextRequest("http://localhost:3000/api/mcp/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: issued.code,
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
      resource: canonicalResource,
      client_id: "claude-desktop",
    }).toString(),
  });
  const validExchangeRes = await oauthTokenRouteModule.POST(validExchangeReq);
  assert.equal(validExchangeRes.status, 200);
  assert.equal(validExchangeRes.headers.get("cache-control"), "no-store");
  const tokenPayload = await validExchangeRes.json();
  assert.equal(tokenPayload.token_type, "Bearer");
  assert.match(tokenPayload.access_token, /^sa_mcp_[a-f0-9]{64}$/);

  // 4. Replay of same code fails
  const replayReq = new NextRequest("http://localhost:3000/api/mcp/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code: issued.code,
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
      resource: canonicalResource,
      client_id: "claude-desktop",
    }),
  });
  const replayRes = await oauthTokenRouteModule.POST(replayReq);
  assert.equal(replayRes.status, 400);

  // 5. Exchanged token works against /api/mcp and lists only granted tools
  const listRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token: tokenPayload.access_token,
      body: { jsonrpc: "2.0", id: 10, method: "tools/list" },
    })
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.deepEqual(
    listJson.result.tools.map((t: { name: string }) => t.name),
    ["list_clients", "get_campaign_metrics"]
  );
});

test("P4.5.1 Cross-agency + same-agency restricted-client isolation, non-secret outputs, and tool scope enforcement", async () => {
  const { prisma } = prismaModule;
  const agencyA = await prisma.agency.create({ data: { name: "Agency Alpha" } });
  const agencyB = await prisma.agency.create({ data: { name: "Agency Beta" } });
  const adminA = await prisma.user.create({
    data: { email: "alpha-admin@example.com", role: "ADMIN", agencyId: agencyA.id },
  });

  const allowedClient = await prisma.client.create({
    data: { name: "Alpha Allowed", agencyId: agencyA.id },
  });
  const restrictedSiblingClient = await prisma.client.create({
    data: { name: "Alpha Restricted Sibling", agencyId: agencyA.id },
  });
  const foreignClient = await prisma.client.create({
    data: { name: "Beta Foreign", agencyId: agencyB.id },
  });

  const yesterday = new Date(Date.now() - 86_400_000);
  await prisma.campaignMetric.createMany({
    data: [
      {
        clientId: allowedClient.id,
        platform: "META",
        campaignId: "camp-a1",
        date: yesterday,
        spend: 1200,
        impressions: 8000,
        clicks: 240,
        conversions: 12,
      },
      {
        clientId: restrictedSiblingClient.id,
        platform: "META",
        campaignId: "camp-a2",
        date: yesterday,
        spend: 9999,
        impressions: 50000,
        clicks: 1000,
        conversions: 50,
      },
      {
        clientId: foreignClient.id,
        platform: "GOOGLE",
        campaignId: "camp-b1",
        date: yesterday,
        spend: 5555,
        impressions: 20000,
        clicks: 400,
        conversions: 20,
      },
    ],
  });

  await prisma.metaAccount.create({
    data: {
      clientId: allowedClient.id,
      accountId: "act_12345",
      accessToken: "super-secret-meta-token",
      refreshToken: "super-secret-meta-refresh",
      tokenExpiry: new Date(Date.now() + 86_400_000),
      lastSyncStatus: "SUCCESS",
    },
  });

  const cluster = await prisma.keywordCluster.create({
    data: {
      agencyId: agencyA.id,
      clientId: allowedClient.id,
      name: "Pune Courses",
      intent: "COMMERCIAL",
    },
  });
  await prisma.keywordIdea.create({
    data: {
      clusterId: cluster.id,
      agencyId: agencyA.id,
      clientId: allowedClient.id,
      keyword: "digital marketing course pune",
      intent: "COMMERCIAL",
      metricsSource: "GOOGLE_KEYWORD_PLANNER",
      avgMonthlySearches: 4400,
    },
  });

  const { token } = await serverAuthModule.createMcpApiToken({
    agencyId: agencyA.id,
    createdByUserId: adminA.id,
    name: "Restricted Client Token",
    clientScopeMode: "RESTRICTED",
    allowedClientIds: [allowedClient.id],
    allowedTools: ["list_clients", "get_sync_status", "get_campaign_metrics", "list_keyword_clusters"],
  });

  // 1. tools/call on ungranted tool -> 403 insufficient_scope
  const forbiddenToolRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: { name: "draft_ad_copy", arguments: { clientId: allowedClient.id } },
      },
    })
  );
  assert.equal(forbiddenToolRes.status, 403);
  assert.match(
    forbiddenToolRes.headers.get("www-authenticate") ?? "",
    /error="insufficient_scope"/
  );

  // 2. Allowed client metrics succeed
  const allowedMetricsRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "get_campaign_metrics",
          arguments: { clientId: allowedClient.id, days: 7 },
        },
      },
    })
  );
  assert.equal(allowedMetricsRes.status, 200);
  const allowedMetricsJson = await allowedMetricsRes.json();
  assert.equal(allowedMetricsJson.result.structuredContent.totals.spend, 1200);

  // 3. Same-agency restricted sibling client denied on get_campaign_metrics and resources/read
  const siblingMetricsRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: {
          name: "get_campaign_metrics",
          arguments: { clientId: restrictedSiblingClient.id, days: 7 },
        },
      },
    })
  );
  assert.equal(siblingMetricsRes.status, 403);

  const siblingResourceRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 23,
        method: "resources/read",
        params: { uri: `superadverts://clients/${restrictedSiblingClient.id}/summary` },
      },
    })
  );
  assert.equal(siblingResourceRes.status, 403);

  // 4. Cross-agency client denied on get_campaign_metrics and resources/read
  const foreignMetricsRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 24,
        method: "tools/call",
        params: {
          name: "get_campaign_metrics",
          arguments: { clientId: foreignClient.id, days: 7 },
        },
      },
    })
  );
  assert.equal(foreignMetricsRes.status, 403);

  const foreignResourceRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 25,
        method: "resources/read",
        params: { uri: `superadverts://clients/${foreignClient.id}/summary` },
      },
    })
  );
  assert.equal(foreignResourceRes.status, 403);

  // 5. Allowed resources/read & resources/list only see allowedClient
  const resList = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: { jsonrpc: "2.0", id: 26, method: "resources/list" },
    })
  );
  const resListJson = await resList.json();
  assert.equal(resListJson.result.resources.length, 1);
  assert.equal(
    resListJson.result.resources[0].uri,
    `superadverts://clients/${allowedClient.id}/summary`
  );

  const allowedResRead = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 27,
        method: "resources/read",
        params: { uri: `superadverts://clients/${allowedClient.id}/summary` },
      },
    })
  );
  assert.equal(allowedResRead.status, 200);

  // 6. get_sync_status never leaks accessToken/refreshToken & list_keyword_clusters returns ideas
  const syncRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 28,
        method: "tools/call",
        params: { name: "get_sync_status", arguments: { clientId: allowedClient.id } },
      },
    })
  );
  assert.equal(syncRes.status, 200);
  const syncRaw = await syncRes.text();
  assert.equal(syncRaw.includes("super-secret-meta-token"), false);
  assert.equal(syncRaw.includes("super-secret-meta-refresh"), false);

  const kwRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 29,
        method: "tools/call",
        params: { name: "list_keyword_clusters", arguments: { clientId: allowedClient.id } },
      },
    })
  );
  assert.equal(kwRes.status, 200);
  const kwJson = await kwRes.json();
  assert.equal(kwJson.result.structuredContent.clusters.length, 1);
  assert.equal(kwJson.result.structuredContent.clusters[0].ideas[0].keyword, "digital marketing course pune");
});

test("P4.5.1 draft_ad_copy charges exactly 1 logical credit, revoking token dead-letters queued job and releases credits, and gives immediate 401", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Draft Billing Agency" } });
  const admin = await prisma.user.create({
    data: { email: "draft-admin@example.com", role: "ADMIN", agencyId: agency.id },
  });
  const client = await prisma.client.create({
    data: { name: "Draft Client", agencyId: agency.id },
  });

  const { token, record } = await serverAuthModule.createMcpApiToken({
    agencyId: agency.id,
    createdByUserId: admin.id,
    name: "Draft Token",
    clientScopeMode: "RESTRICTED",
    allowedClientIds: [client.id],
    allowedTools: ["draft_ad_copy"],
  });

  const draftRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: {
        jsonrpc: "2.0",
        id: 30,
        method: "tools/call",
        params: {
          name: "draft_ad_copy",
          arguments: {
            clientId: client.id,
            channel: "GOOGLE",
            brief: "Launch Diwali discount campaign for Pune clinic.",
            idempotencyKey: "draft-idem-1",
          },
        },
      },
    })
  );
  assert.equal(draftRes.status, 200);
  const draftJson = await draftRes.json();
  const jobId = draftJson.result.structuredContent.jobId as string;
  const reservationId = draftJson.result.structuredContent.reservationId as string;
  assert.ok(jobId);
  assert.ok(reservationId);

  const jobRow = await prisma.backgroundJob.findUnique({ where: { id: jobId } });
  assert.equal(jobRow?.grantId, record.id);
  assert.equal(jobRow?.reservationId, reservationId);
  assert.equal(jobRow?.status, "QUEUED");

  // Exactly 1 logical credit charged (1 from copywriting reservation, 0 from mcp_tool usage log)
  const usageRows = await prisma.usageEvent.findMany({
    where: { agencyId: agency.id },
  });
  const totalCredits = usageRows.reduce((sum, u) => sum + u.creditUnits, 0);
  assert.equal(totalCredits, 1);
  assert.ok(
    usageRows.some((u) => u.workflowType === "mcp_tool" && u.creditUnits === 0)
  );
  assert.ok(
    usageRows.some(
      (u) =>
        u.workflowType === "copywriting" &&
        u.reservationStatus === "RESERVED" &&
        u.creditUnits === 1
    )
  );

  // AuditLog recorded
  const auditRows = await prisma.auditLog.findMany({
    where: { agencyId: agency.id, action: "mcp.tool.call" },
  });
  assert.equal(auditRows.length, 1);

  // Revoke token BEFORE worker runs
  const revoked = await serverAuthModule.revokeMcpApiToken(agency.id, record.id);
  assert.ok(revoked?.revokedAt);

  // Immediate 401 on revoked token
  const afterRevokeRes = await mcpRouteModule.POST(
    makeMcpRequest({
      token,
      body: { jsonrpc: "2.0", id: 31, method: "ping" },
    })
  );
  assert.equal(afterRevokeRes.status, 401);

  // Worker processes queued job -> detects revoked grant -> DEAD_LETTER and releases credits
  const processed = await jobsModule.JobQueueService.processJobById(jobId);
  assert.equal(processed?.status, "DEAD_LETTER");
  assert.match(processed?.lastError ?? "", /revoked/i);

  const releasedReservation = await prisma.usageEvent.findUnique({
    where: { id: reservationId },
  });
  assert.equal(releasedReservation?.reservationStatus, "RELEASED");
  assert.equal(releasedReservation?.creditUnits, 0);
});
