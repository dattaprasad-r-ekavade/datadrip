import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { createClient } from "@libsql/client";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-tier4-chaos-"));
const dbPath = path.join(tempDir, "test.db");
const dbUrl = `file:${dbPath.replace(/\\/g, "/")}`;

process.env.DATABASE_URL = dbUrl;
process.env.AUTH_SECRET = "test-secret-key-for-tier4-load-chaos-32chars!!";
process.env.NEXTAUTH_SECRET = process.env.AUTH_SECRET;
process.env.AUTH_URL = "http://localhost:3000";
process.env.NEXTAUTH_URL = "http://localhost:3000";
process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-tier4-chaos-32chars!";
process.env.CRON_SECRET = "test-cron-secret-tier4-chaos-1234";
delete process.env.TURSO_DATABASE_URL;

let prisma: typeof import("@/lib/prisma").prisma;
let jobModule: typeof import("@/lib/services/jobs");
let assessmentModule: typeof import("@/lib/services/assessment");
let researchModule: typeof import("@/lib/services/research");
let benchModule: typeof import("@/scripts/load-benchmark");
let migrationModule: typeof import("@/scripts/run-turso-migration");
let normalizeModule: typeof import("@/scripts/normalize-libsql-timestamps");

before(async () => {
  execSync("npx prisma migrate deploy", {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: "pipe",
  });

  await import("@/lib/env");
  ({ prisma } = await import("@/lib/prisma"));
  jobModule = await import("@/lib/services/jobs");
  assessmentModule = await import("@/lib/services/assessment");
  researchModule = await import("@/lib/services/research");
  benchModule = await import("@/scripts/load-benchmark");
  migrationModule = await import("@/scripts/run-turso-migration");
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

test("1. CI-fast multi-tenant load & chaos benchmark enforces tenant isolation, zero duplicate emails, zero quota overruns, and fault recovery", async () => {
  const report = await benchModule.runLoadBenchmark({
    profile: "sqlite-local",
    dbUrl,
    skipMigrations: true,
    keepPrismaConnected: true,
    agencies: 4,
    clientsPerAgency: 3,
    days: 7,
    concurrency: 8,
    faultRate: 0.35,
    seed: 20261215,
  });

  assert.equal(report.safetyPassed, true, `Safety failures: ${report.failures.join("; ")}`);
  assert.equal(report.phases.readBurst.tenantLeaks, 0);
  assert.equal(report.phases.reportDelivery.duplicates, 0);
  assert.equal(report.phases.quotaBurst.quotaOverruns, 0);
  assert.equal(report.phases.jobQueueDrain.leaseFencingViolations, 0);

  assert.ok(report.phases.jobQueueDrain.completed > 0, "Expected completed jobs > 0");
  assert.ok(
    report.phases.jobQueueDrain.retriedFaultsRecovered > 0,
    "Expected retriedFaultsRecovered > 0 under fault injection"
  );
  assert.ok(
    report.phases.jobQueueDrain.deadLettered > 0,
    "Expected permanent fault jobs to reach DEAD_LETTER"
  );

  assert.equal(Number.isFinite(report.phases.readBurst.p95Ms), true);
  assert.equal(Number.isFinite(report.phases.reportDelivery.p95Ms), true);
  assert.equal(Number.isFinite(report.phases.jobQueueDrain.p95Ms), true);
  assert.equal(Number.isFinite(report.phases.quotaBurst.p95Ms), true);
  assert.equal(Number.isFinite(report.peakRssMb), true);
  assert.ok(report.peakRssMb > 0);
  assert.equal(
    Number.isFinite(report.costEstimate.estimatedInrPer1000CompletedJobs.totalInrPer1000),
    true
  );
});

test("2. H9 Queue Lease Fencing prevents slow worker #1 from overwriting worker #2's COMPLETED result", async () => {
  const agency = await prisma.agency.create({ data: { name: "Lease Fence Agency" } });
  const client = await prisma.client.create({
    data: { agencyId: agency.id, name: "Lease Fence Client" },
  });

  const { job } = await jobModule.JobQueueService.enqueue({
    agencyId: agency.id,
    clientId: client.id,
    jobType: "AD_COPYWRITING",
    idempotencyKey: "lease-fencing-h9-probe",
    maxAttempts: 3,
    payload: { clientId: client.id, channel: "GOOGLE", brief: "Fence probe" },
  });

  let signalWorker1Claimed!: () => void;
  const worker1Claimed = new Promise<void>((resolve) => {
    signalWorker1Claimed = resolve;
  });
  let releaseWorker1!: () => void;
  const worker1Gate = new Promise<void>((resolve) => {
    releaseWorker1 = resolve;
  });

  const worker1Promise = jobModule.JobQueueService.processJobById(job.id, {
    handlers: {
      AD_COPYWRITING: async (_payload, ctx) => {
        assert.ok(ctx.leaseToken, "Worker #1 must receive a non-null leaseToken");
        signalWorker1Claimed();
        await worker1Gate;
        return { owner: "slow-worker-1", staleCommit: true };
      },
    },
  });

  await worker1Claimed;
  const runningState = await prisma.backgroundJob.findUnique({ where: { id: job.id } });
  assert.equal(runningState?.status, "RUNNING");
  const leaseToken1 = runningState?.leaseToken;
  assert.ok(leaseToken1);

  // Advance clock beyond 0ms lease timeout so reclaimStaleRunningJobs(0) reclaims it
  await new Promise((resolve) => setTimeout(resolve, 20));
  const reclaimedCount = await jobModule.JobQueueService.reclaimStaleRunningJobs(0);
  assert.ok(reclaimedCount >= 1);

  const afterReclaim = await prisma.backgroundJob.findUnique({ where: { id: job.id } });
  assert.equal(afterReclaim?.status, "QUEUED");
  assert.equal(afterReclaim?.leaseToken, null);

  // Worker #2 claims with a new leaseToken and completes the job
  let leaseToken2: string | null = null;
  const worker2Result = await jobModule.JobQueueService.processJobById(job.id, {
    handlers: {
      AD_COPYWRITING: async (_payload, ctx) => {
        leaseToken2 = ctx.leaseToken;
        return { owner: "fast-worker-2", staleCommit: false };
      },
    },
  });
  assert.ok(leaseToken2 && leaseToken2 !== leaseToken1);
  assert.equal(worker2Result?.status, "COMPLETED");

  // Unblock Worker #1 so it attempts a late commit with stale leaseToken #1
  releaseWorker1();
  await worker1Promise;

  const finalJob = await prisma.backgroundJob.findUnique({ where: { id: job.id } });
  assert.equal(finalJob?.status, "COMPLETED");
  assert.deepEqual(finalJob?.result, { owner: "fast-worker-2", staleCommit: false });
});

test("3. H8 Fresh vs Incremental Turso Migration + CURRENT_TIMESTAMP normalization + PrismaLibSql query parity", async () => {
  const tursoFreshPath = path.join(tempDir, "turso-fresh-h8.db");
  const tursoFreshUrl = `file:${tursoFreshPath.replace(/\\/g, "/")}`;
  const client = createClient({ url: tursoFreshUrl });

  try {
    // First run applies all migrations cleanly on a fresh DB
    const firstRun = await migrationModule.applyIncrementalMigrations(client);
    assert.ok(firstRun.applied.length >= 7);
    assert.equal(firstRun.skipped.length, 0);

    // Second run is 100% idempotent and skips every migration
    const secondRun = await migrationModule.applyIncrementalMigrations(client);
    assert.equal(secondRun.applied.length, 0);
    assert.equal(secondRun.skipped.length, firstRun.applied.length);

    // Insert SQLite space-separated CURRENT_TIMESTAMP strings (`2026-12-15 10:00:00`)
    const sqlTs = "2026-12-15 10:00:00";
    await client.execute({
      sql: `INSERT INTO "Agency" ("id","name","createdAt","updatedAt") VALUES ('ag-h8','H8 Turso Agency',?,?)`,
      args: [sqlTs, sqlTs],
    });
    await client.execute({
      sql: `INSERT INTO "Client" ("id","agencyId","name","createdAt","updatedAt") VALUES ('cl-h8','ag-h8','H8 Turso Client',?,?)`,
      args: [sqlTs, sqlTs],
    });
    await client.execute({
      sql: `INSERT INTO "CampaignMetric" ("id","clientId","platform","campaignId","date","spend","impressions","clicks","conversions","createdAt") VALUES ('m-h8','cl-h8','GOOGLE','cmp-h8',?,1500,6000,150,8,?)`,
      args: [sqlTs, sqlTs],
    });

    const normalizedCount = await normalizeModule.normalizeLibSqlTimestamps(client);
    assert.ok(normalizedCount >= 6);

    const rawRow = await client.execute(`SELECT "date" FROM "CampaignMetric" WHERE "id" = 'm-h8'`);
    assert.equal(rawRow.rows[0]?.date, "2026-12-15T10:00:00.000+00:00");

    const libsqlPrisma = new PrismaClient({
      adapter: new PrismaLibSql({ url: tursoFreshUrl }),
    });
    try {
      const targetDate = new Date("2026-12-15T10:00:00.000Z");
      const found = await libsqlPrisma.campaignMetric.findUnique({
        where: {
          clientId_platform_campaignId_date: {
            clientId: "cl-h8",
            platform: "GOOGLE",
            campaignId: "cmp-h8",
            date: targetDate,
          },
        },
      });
      assert.ok(found, "PrismaLibSql must match normalized CURRENT_TIMESTAMP Date exactly");
      assert.equal(found.id, "m-h8");
      assert.equal(found.date.toISOString(), "2026-12-15T10:00:00.000Z");
    } finally {
      await libsqlPrisma.$disconnect();
    }
  } finally {
    client.close();
  }
});

test("4. M5 Shared Evidence Integration: CRM CSV qualified-lead caveats & connector-only ResearchService against local mock MCP", async () => {
  const agency = await prisma.agency.create({
    data: { name: "M5 Evidence Agency", timezone: "UTC", aiEnabled: false },
  });
  const client = await prisma.client.create({
    data: { agencyId: agency.id, name: "M5 Evidence Client" },
  });

  const yesterday = new Date();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  yesterday.setUTCHours(0, 0, 0, 0);

  await prisma.campaignMetric.create({
    data: {
      clientId: client.id,
      platform: "GOOGLE",
      campaignId: "m5-cmp-1",
      campaignName: "M5 Search",
      date: yesterday,
      spend: 12000,
      impressions: 25000,
      clicks: 400,
      conversions: 40,
      conversionValue: 48000,
      currency: "INR",
    },
  });

  // 4a. CampaignAssessmentService.runGroundedAssessment with crmCsvText surfaces qualified-lead divergence caveats
  const crmCsvText = [
    "date,source,qualified_leads,cost",
    `${yesterday.toISOString().slice(0, 10)},Google Search,5,12000`,
  ].join("\n");

  const assessmentRes = await assessmentModule.CampaignAssessmentService.runGroundedAssessment({
    clientId: client.id,
    agencyId: agency.id,
    days: 7,
    crmCsvText,
  });

  assert.ok(
    assessmentRes.assessment.evidenceMetrics.some(
      (m) => m.metric === "CRM Qualified Leads (External)"
    )
  );
  assert.ok(
    assessmentRes.assessment.caveats.some((c) =>
      /Lead quality gap observed.*5 qualified leads vs 40 platform-reported conversions/i.test(c)
    ),
    `Expected qualified-lead divergence caveat, got: ${JSON.stringify(assessmentRes.assessment.caveats)}`
  );

  // 4b. ResearchService.runSourcedBrief connector-only run (zero sourceUrls) against a local mock MCP server
  const mcpServer = http.createServer((req, res) => {
    let rawBody = "";
    req.on("data", (chunk) => {
      rawBody += chunk.toString("utf8");
    });
    req.on("end", () => {
      const rpc = JSON.parse(rawBody || "{}") as {
        id?: string | number;
        method?: string;
        params?: { name?: string };
      };
      const sendJson = (payload: unknown) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };

      if (rpc.method === "server/discover") {
        sendJson({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            protocolVersion: "2026-07-28",
            serverInfo: { name: "mock-research-mcp", version: "1.0.0" },
          },
        });
        return;
      }
      if (rpc.method === "initialize") {
        sendJson({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            protocolVersion: "2025-11-25",
            serverInfo: { name: "mock-research-mcp", version: "1.0.0" },
          },
        });
        return;
      }
      if (rpc.method === "tools/list") {
        sendJson({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            tools: [
              {
                name: "get_competitor_signals",
                description: "Read competitor landing page and ad copy signals",
                annotations: { readOnlyHint: true },
              },
            ],
          },
        });
        return;
      }
      if (rpc.method === "tools/call") {
        sendJson({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [
              {
                type: "text",
                text: "Competitor offers 14-day free audit and flat INR 999 onboarding fee.",
              },
            ],
            structuredContent: {
              qualifiedLeads: 18,
            },
            isError: false,
          },
        });
        return;
      }
      sendJson({
        jsonrpc: "2.0",
        id: rpc.id,
        error: { code: -32601, message: "Unknown method" },
      });
    });
  });

  await new Promise<void>((resolve) => {
    mcpServer.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = mcpServer.address();
  const port = addr && typeof addr === "object" ? addr.port : 0;
  const serverOrigin = `http://127.0.0.1:${port}`;

  try {
    const conn = await prisma.mcpConnection.create({
      data: {
        agencyId: agency.id,
        name: "Research Signal Connector",
        serverUrl: `${serverOrigin}/mcp`,
        serverOrigin,
        allowedTools: ["get_competitor_signals"],
        toolClassifications: { get_competitor_signals: "READ" },
        allowWriteTools: false,
        status: "ACTIVE",
      },
    });
    await prisma.mcpClientBinding.create({
      data: {
        agencyId: agency.id,
        connectionId: conn.id,
        clientId: client.id,
        enabledTools: ["get_competitor_signals"],
      },
    });

    const researchRes = await researchModule.ResearchService.runSourcedBrief({
      agencyId: agency.id,
      clientId: client.id,
      topic: "Q4 Competitor Pricing & CTA Signals",
      sourceUrls: [],
      transportOptions: { allowHttpForTests: true, allowedPorts: [port] },
    });

    assert.equal(researchRes.fetchErrors.length, 0);
    assert.equal(researchRes.brief.sources.length, 1);
    assert.equal(
      researchRes.brief.sources[0].sourceUrl,
      "mcp://research-signal-connector/get_competitor_signals"
    );
    assert.match(researchRes.brief.sources[0].quotedSnippet, /14-day free audit/i);
  } finally {
    await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
  }
});
