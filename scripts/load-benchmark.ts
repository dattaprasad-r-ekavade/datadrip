#!/usr/bin/env tsx
/**
 * P3.4.1 — Reproducible Multi-Tenant Load, Concurrency & Failure-Injection Suite.
 *
 * Profiles:
 *   - sqlite-local  (default, isolated temp SQLite DB or --db)
 *   - libsql-local  (local file via @libsql/client + @prisma/adapter-libsql)
 *   - turso-staging (remote Turso libSQL via --db / TURSO_DATABASE_URL)
 *
 * Exports `runLoadBenchmark(config)` for both CLI usage and automated CI tests.
 */

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { NextRequest } from "next/server";

export type BenchmarkProfile = "sqlite-local" | "libsql-local" | "turso-staging";

export interface LoadBenchmarkConfig {
  profile?: BenchmarkProfile;
  dbUrl?: string;
  httpBaseUrl?: string;
  agencies?: number;
  clientsPerAgency?: number;
  days?: number;
  concurrency?: number;
  faultRate?: number;
  seed?: number;
  json?: boolean;
  /** Internal/test option: skip running migrations when the caller already prepared the DB. */
  skipMigrations?: boolean;
  /** Internal/test option: keep shared Prisma singleton connected after benchmark completes. */
  keepPrismaConnected?: boolean;
}

export interface PhaseLatencyStats {
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface LoadBenchmarkReport {
  nodeVersion: string;
  profile: BenchmarkProfile;
  seed: number;
  runId: string;
  datasetSize: {
    agencies: number;
    clients: number;
    days: number;
    metricRows: number;
    reports: number;
    jobs: number;
  };
  concurrency: number;
  faultRate: number;
  faultDistribution: {
    totalUpstreamRequests: number;
    status200: number;
    status429: number;
    status503: number;
    retriedFaultsRecovered: number;
    deadLetteredJobs: number;
  };
  phases: {
    readBurst: PhaseLatencyStats & {
      requests: number;
      errors: number;
      tenantLeaks: number;
    };
    reportDelivery: PhaseLatencyStats & {
      reportsTargeted: number;
      workerCalls: number;
      deliveriesSent: number;
      duplicates: number;
      contentionErrors: number;
    };
    jobQueueDrain: PhaseLatencyStats & {
      enqueued: number;
      completed: number;
      deadLettered: number;
      totalAttempts: number;
      retries: number;
      retriedFaultsRecovered: number;
      leaseFencingViolations: number;
      contentionErrors: number;
      queueDrainMs: number;
    };
    quotaBurst: PhaseLatencyStats & {
      capCredits: number;
      attemptedRequests: number;
      allowedRequests: number;
      blockedRequests: number;
      reservedCredits: number;
      quotaOverruns: number;
      contentionErrors: number;
    };
    httpMcpBenchmark?: PhaseLatencyStats & {
      baseUrl: string;
      healthEndpoint: string;
      healthStatus: number;
      requests: number;
      errors: number;
      tenantLeaks: number;
    };
  };
  contentionErrorsTotal: number;
  peakRssMb: number;
  costEstimate: {
    measured: {
      completedJobs: number;
      deadLetteredJobs: number;
      totalJobAttempts: number;
      totalRetries: number;
      fault429Count: number;
      fault503Count: number;
      queueDrainMs: number;
      avgComputeMsPerJob: number;
      totalInputTokens: number;
      totalOutputTokens: number;
    };
    assumptions: {
      inrPerUsd: number;
      model: string;
      inputUsdPer1MTokens: number;
      outputUsdPer1MTokens: number;
      workerComputeUsdPerHour: number;
      dbOpsPerAttempt: number;
      dbOpsUsdPer1M: number;
      note: string;
    };
    estimatedInrPer1000CompletedJobs: {
      aiTokenInrPer1000: number;
      workerComputeInrPer1000: number;
      dbOpsInrPer1000: number;
      totalInrPer1000: number;
    };
  };
  safetyPassed: boolean;
  failures: string[];
}

function createMulberry32(seed: number) {
  let a = seed >>> 0;
  return function nextRandom(): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashFraction(seed: number, key: string): number {
  const hex = createHash("sha256").update(`${seed}:${key}`).digest("hex").slice(0, 8);
  return parseInt(hex, 16) / 0xffffffff;
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1)
  );
  return Math.round(sortedAsc[idx] * 100) / 100;
}

function computeLatencies(samplesMs: number[]): PhaseLatencyStats {
  if (samplesMs.length === 0) {
    return { p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  return {
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
  };
}

function isContentionError(err: unknown): boolean {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code)
      : "";
  if (code === "P1008" || code === "P2028" || code === "P2034") {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /SQLITE_BUSY|database is locked|database table is locked|timed out|Transaction already closed|deadlock/i.test(
    msg
  );
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length || 1));

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  });

  await Promise.all(workers);
  return results;
}

interface MockUpstreamServer {
  baseUrl: string;
  stats: {
    totalRequests: number;
    status200: number;
    status429: number;
    status503: number;
  };
  close: () => Promise<void>;
}

async function startMockUpstreamServer(
  seed: number,
  faultRate: number
): Promise<MockUpstreamServer> {
  const stats = {
    totalRequests: 0,
    status200: 0,
    status429: 0,
    status503: 0,
  };
  const rand = createMulberry32(seed ^ 0x9e3779b9);

  const server = http.createServer((req, res) => {
    stats.totalRequests += 1;
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const jobId = reqUrl.searchParams.get("jobId") ?? `req-${stats.totalRequests}`;
    const attempt = Number(reqUrl.searchParams.get("attempt") ?? "1");
    const forcePermanent = reqUrl.searchParams.get("forcePermanent") === "1";
    const guaranteedRetry = reqUrl.searchParams.get("guaranteedRetry") === "1";

    const latencyMs = 2 + Math.floor(rand() * 6);

    setTimeout(() => {
      if (res.writableEnded) return;

      if (forcePermanent) {
        stats.status503 += 1;
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Upstream permanently unavailable" }));
        return;
      }

      const roll = hashFraction(seed, `${jobId}:${attempt}`);
      const shouldInjectFault =
        faultRate > 0 &&
        ((guaranteedRetry && attempt === 1) ||
          (attempt === 1 && roll < faultRate) ||
          (attempt === 2 && roll < faultRate * 0.4));

      if (shouldInjectFault) {
        const use429 = Math.floor(roll * 100) % 2 === 0;
        if (use429) {
          stats.status429 += 1;
          res.writeHead(429, {
            "Content-Type": "application/json",
            "Retry-After": "1",
          });
          res.end(JSON.stringify({ error: "Rate limited by upstream provider" }));
          return;
        }
        stats.status503 += 1;
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Transient upstream 503" }));
        return;
      }

      stats.status200 += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          endpoint: reqUrl.pathname,
          attempt,
          inputTokens: 1500,
          outputTokens: 400,
        })
      );
    }, latencyMs);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = addr && typeof addr === "object" ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    stats,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function ensureBenchmarkEnvDefaults() {
  if (!process.env.NEXTAUTH_SECRET) {
    process.env.NEXTAUTH_SECRET = "bench-nextauth-secret-32-chars-minimum";
  }
  if (!process.env.AUTH_SECRET) {
    process.env.AUTH_SECRET = process.env.NEXTAUTH_SECRET;
  }
  if (!process.env.NEXTAUTH_URL) {
    process.env.NEXTAUTH_URL = "http://localhost:3000";
  }
  if (!process.env.AUTH_URL) {
    process.env.AUTH_URL = process.env.NEXTAUTH_URL;
  }
  if (!process.env.TOKEN_ENCRYPTION_KEY) {
    process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  }
  if (!process.env.OAUTH_STATE_SECRET) {
    process.env.OAUTH_STATE_SECRET = "bench-oauth-state-secret-32-chars-min";
  }
  if (!process.env.CRON_SECRET) {
    process.env.CRON_SECRET = "bench-cron-secret-32-chars-minimum";
  }
}

export async function runLoadBenchmark(
  rawConfig: LoadBenchmarkConfig = {}
): Promise<LoadBenchmarkReport> {
  const profile: BenchmarkProfile = rawConfig.profile ?? "sqlite-local";
  const agenciesCount = Math.max(1, Math.floor(rawConfig.agencies ?? 5));
  const clientsPerAgency = Math.max(1, Math.floor(rawConfig.clientsPerAgency ?? 4));
  const days = Math.max(1, Math.floor(rawConfig.days ?? 14));
  const concurrency = Math.max(1, Math.floor(rawConfig.concurrency ?? 8));
  const faultRate = Math.min(1, Math.max(0, Number(rawConfig.faultRate ?? 0.3)));
  const seed = Math.floor(rawConfig.seed ?? 20261215);
  const runId = `bench-${seed}-${Date.now().toString(36)}`;

  ensureBenchmarkEnvDefaults();

  let tempDir: string | null = null;
  let peakRssBytes = process.memoryUsage().rss;
  const sampleRss = () => {
    const rss = process.memoryUsage().rss;
    if (rss > peakRssBytes) peakRssBytes = rss;
  };

  if (profile === "sqlite-local") {
    if (rawConfig.dbUrl) {
      process.env.DATABASE_URL = rawConfig.dbUrl;
    } else {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-bench-sqlite-"));
      const dbPath = path.join(tempDir, "bench.db");
      process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, "/")}`;
    }
    delete process.env.TURSO_DATABASE_URL;

    if (!rawConfig.skipMigrations) {
      execSync("npx prisma migrate deploy", {
        cwd: process.cwd(),
        env: { ...process.env },
        stdio: "pipe",
      });
    }
  } else if (profile === "libsql-local") {
    let targetUrl = rawConfig.dbUrl;
    if (!targetUrl) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-bench-libsql-"));
      const dbPath = path.join(tempDir, "bench-libsql.db");
      targetUrl = `file:${dbPath.replace(/\\/g, "/")}`;
    }
    process.env.TURSO_DATABASE_URL = targetUrl;
    process.env.DATABASE_URL = targetUrl;

    if (!rawConfig.skipMigrations) {
      const { applyIncrementalMigrations } = await import("@/scripts/run-turso-migration");
      const { normalizeLibSqlTimestamps } = await import(
        "@/scripts/normalize-libsql-timestamps"
      );
      const libsql = createClient({ url: targetUrl });
      try {
        await applyIncrementalMigrations(libsql);
        await normalizeLibSqlTimestamps(libsql);
      } finally {
        libsql.close();
      }
    }
  } else if (profile === "turso-staging") {
    const targetUrl = rawConfig.dbUrl ?? process.env.TURSO_DATABASE_URL;
    if (!targetUrl) {
      throw new Error(
        "turso-staging profile requires --db <url> or TURSO_DATABASE_URL environment variable"
      );
    }
    process.env.TURSO_DATABASE_URL = targetUrl;
    process.env.DATABASE_URL = targetUrl;

    if (!rawConfig.skipMigrations) {
      const { applyIncrementalMigrations } = await import("@/scripts/run-turso-migration");
      const { normalizeLibSqlTimestamps } = await import(
        "@/scripts/normalize-libsql-timestamps"
      );
      const libsql = createClient({
        url: targetUrl,
        authToken: process.env.TURSO_AUTH_TOKEN,
      });
      try {
        await applyIncrementalMigrations(libsql);
        await normalizeLibSqlTimestamps(libsql);
      } finally {
        libsql.close();
      }
    }
  }

  await import("@/lib/env");
  const { prisma } = await import("@/lib/prisma");
  const { AnalyticsService } = await import("@/lib/services/analytics");
  const { ReportService } = await import("@/lib/services/report");
  const { JobQueueService } = await import("@/lib/services/jobs");
  const { QuotaService } = await import("@/lib/services/quotas");
  const { createMcpApiToken } = await import("@/lib/mcp/server-auth");
  const { POST: mcpRoutePost } = await import("@/app/api/mcp/route");

  const mockUpstream = await startMockUpstreamServer(seed, faultRate);

  try {
    // ------------------------------------------------------------------
    // Seed Multi-Tenant Dataset
    // ------------------------------------------------------------------
    interface SeededAgency {
      index: number;
      id: string;
      clients: Array<{ id: string; index: number }>;
      expectedTotalSpend: number;
      restrictedToken: string;
      fullToken: string;
    }

    const seededAgencies: SeededAgency[] = [];
    let totalMetricRows = 0;

    // Build complete-day UTC midnight dates ending yesterday so AnalyticsService includes them cleanly
    const dayDates: Date[] = [];
    const baseDay = new Date();
    baseDay.setUTCHours(0, 0, 0, 0);
    baseDay.setUTCDate(baseDay.getUTCDate() - 1);
    for (let d = 0; d < days; d += 1) {
      const dt = new Date(baseDay);
      dt.setUTCDate(baseDay.getUTCDate() - d);
      dayDates.push(dt);
    }

    for (let a = 0; a < agenciesCount; a += 1) {
      const agency = await prisma.agency.create({
        data: {
          name: `${runId}-Agency-${a}`,
          timezone: "UTC",
          plan: "GROWTH",
          aiEnabled: false,
        },
      });
      const user = await prisma.user.create({
        data: {
          email: `${runId}-admin-${a}@bench.local`,
          role: "ADMIN",
          agencyId: agency.id,
        },
      });

      const clients: Array<{ id: string; index: number }> = [];
      let expectedTotalSpend = 0;
      const metricRowsToCreate: Array<{
        clientId: string;
        platform: "GOOGLE" | "META";
        campaignId: string;
        campaignName: string;
        date: Date;
        spend: number;
        impressions: number;
        clicks: number;
        conversions: number;
        conversionValue: number;
        currency: string;
      }> = [];

      for (let c = 0; c < clientsPerAgency; c += 1) {
        const client = await prisma.client.create({
          data: {
            agencyId: agency.id,
            name: `${runId}-Client-${a}-${c}`,
            reportRecipients: `ops-${a}-${c}@${runId}.local`,
            autoSendReports: true,
          },
        });
        clients.push({ id: client.id, index: c });

        for (let d = 0; d < dayDates.length; d += 1) {
          const googleSpend = (a + 1) * 100 + (c + 1) * 20 + d;
          const metaSpend = (a + 1) * 80 + (c + 1) * 15 + d;
          expectedTotalSpend += googleSpend + metaSpend;

          metricRowsToCreate.push(
            {
              clientId: client.id,
              platform: "GOOGLE",
              campaignId: `${runId}-ag${a}-cl${c}-g`,
              campaignName: `Google Search ${a}-${c}`,
              date: dayDates[d],
              spend: googleSpend,
              impressions: 2000 + d * 50,
              clicks: 80 + d,
              conversions: 4,
              conversionValue: googleSpend * 3,
              currency: "INR",
            },
            {
              clientId: client.id,
              platform: "META",
              campaignId: `${runId}-ag${a}-cl${c}-m`,
              campaignName: `Meta Prospecting ${a}-${c}`,
              date: dayDates[d],
              spend: metaSpend,
              impressions: 3000 + d * 40,
              clicks: 60 + d,
              conversions: 3,
              conversionValue: metaSpend * 2.5,
              currency: "INR",
            }
          );
        }
      }

      await prisma.campaignMetric.createMany({ data: metricRowsToCreate });
      totalMetricRows += metricRowsToCreate.length;

      const restrictedAllowedIds = [clients[0].id];
      const { token: restrictedToken } = await createMcpApiToken({
        agencyId: agency.id,
        createdByUserId: user.id,
        name: `${runId}-restricted-${a}`,
        clientScopeMode: "RESTRICTED",
        allowedClientIds: restrictedAllowedIds,
        allowedTools: ["list_clients", "get_campaign_metrics"],
      });

      const { token: fullToken } = await createMcpApiToken({
        agencyId: agency.id,
        createdByUserId: user.id,
        name: `${runId}-full-${a}`,
        clientScopeMode: "ALL_IN_AGENCY",
        allowedTools: ["list_clients", "get_campaign_metrics"],
      });

      seededAgencies.push({
        index: a,
        id: agency.id,
        clients,
        expectedTotalSpend,
        restrictedToken,
        fullToken,
      });
    }

    sampleRss();

    // ------------------------------------------------------------------
    // Phase 1: Interactive Multi-Tenant Read Burst + Tenant Isolation
    // ------------------------------------------------------------------
    type ReadTask =
      | { kind: "summary"; agency: SeededAgency }
      | { kind: "topCampaigns"; agency: SeededAgency }
      | { kind: "spendTrend"; agency: SeededAgency }
      | { kind: "mcpListRestricted"; agency: SeededAgency }
      | { kind: "mcpMetricsAllowed"; agency: SeededAgency }
      | { kind: "mcpMetricsBlockedSameAgency"; agency: SeededAgency; forbiddenClientId: string }
      | { kind: "mcpMetricsBlockedCrossAgency"; agency: SeededAgency; foreignClientId: string };

    const readTasks: ReadTask[] = [];
    for (let round = 0; round < 3; round += 1) {
      for (const ag of seededAgencies) {
        readTasks.push({ kind: "summary", agency: ag });
        readTasks.push({ kind: "topCampaigns", agency: ag });
        readTasks.push({ kind: "spendTrend", agency: ag });
        readTasks.push({ kind: "mcpListRestricted", agency: ag });
        readTasks.push({ kind: "mcpMetricsAllowed", agency: ag });
        if (ag.clients.length >= 2) {
          readTasks.push({
            kind: "mcpMetricsBlockedSameAgency",
            agency: ag,
            forbiddenClientId: ag.clients[1].id,
          });
        }
        if (seededAgencies.length >= 2) {
          const otherAgency = seededAgencies[(ag.index + 1) % seededAgencies.length];
          readTasks.push({
            kind: "mcpMetricsBlockedCrossAgency",
            agency: ag,
            foreignClientId: otherAgency.clients[0].id,
          });
        }
      }
    }

    let readErrors = 0;
    let tenantLeaks = 0;
    const readLatencies: number[] = [];

    const callInProcessMcp = async (token: string, body: unknown, ipSuffix: number) => {
      const req = new NextRequest("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "x-forwarded-for": `10.10.0.${(ipSuffix % 250) + 1}`,
        },
        body: JSON.stringify(body),
      });
      const res = await mcpRoutePost(req);
      const json = (await res.json()) as {
        result?: { structuredContent?: Record<string, unknown> };
        error?: { code?: number; message?: string };
      };
      return { status: res.status, json };
    };

    await runWithConcurrency(readTasks, concurrency, async (task, idx) => {
      const started = performance.now();
      try {
        switch (task.kind) {
          case "summary": {
            const summary = await AnalyticsService.getAgencySummary(task.agency.id, days);
            if (Math.abs(summary.spend - task.agency.expectedTotalSpend) > 0.01) {
              tenantLeaks += 1;
            }
            break;
          }
          case "topCampaigns": {
            const campaigns = await AnalyticsService.getTopCampaigns(task.agency.id, days, 20);
            const expectedPrefix = `${runId}-ag${task.agency.index}-`;
            for (const c of campaigns) {
              if (!c.campaignId.startsWith(expectedPrefix)) {
                tenantLeaks += 1;
              }
            }
            break;
          }
          case "spendTrend": {
            const trend = await AnalyticsService.getSpendTrend(task.agency.id, days);
            if (trend.length === 0) {
              readErrors += 1;
            }
            break;
          }
          case "mcpListRestricted": {
            const { status, json } = await callInProcessMcp(
              task.agency.restrictedToken,
              {
                jsonrpc: "2.0",
                id: idx + 1,
                method: "tools/call",
                params: { name: "list_clients", arguments: {} },
              },
              idx
            );
            if (status !== 200) {
              readErrors += 1;
              break;
            }
            const listed =
              (json.result?.structuredContent?.clients as Array<{
                id: string;
                agencyId: string;
              }>) ?? [];
            if (
              listed.length !== 1 ||
              listed[0].id !== task.agency.clients[0].id ||
              listed[0].agencyId !== task.agency.id
            ) {
              tenantLeaks += 1;
            }
            break;
          }
          case "mcpMetricsAllowed": {
            const { status, json } = await callInProcessMcp(
              task.agency.restrictedToken,
              {
                jsonrpc: "2.0",
                id: idx + 1,
                method: "tools/call",
                params: {
                  name: "get_campaign_metrics",
                  arguments: { clientId: task.agency.clients[0].id, days },
                },
              },
              idx
            );
            if (status !== 200) {
              readErrors += 1;
              break;
            }
            const metrics =
              (json.result?.structuredContent?.metrics as Array<{ campaignId: string }>) ?? [];
            const expectedPrefix = `${runId}-ag${task.agency.index}-cl0-`;
            for (const m of metrics) {
              if (!m.campaignId.startsWith(expectedPrefix)) {
                tenantLeaks += 1;
              }
            }
            break;
          }
          case "mcpMetricsBlockedSameAgency": {
            const { status, json } = await callInProcessMcp(
              task.agency.restrictedToken,
              {
                jsonrpc: "2.0",
                id: idx + 1,
                method: "tools/call",
                params: {
                  name: "get_campaign_metrics",
                  arguments: { clientId: task.forbiddenClientId, days },
                },
              },
              idx
            );
            if (status === 200 || json.result) {
              tenantLeaks += 1;
            }
            break;
          }
          case "mcpMetricsBlockedCrossAgency": {
            const { status, json } = await callInProcessMcp(
              task.agency.fullToken,
              {
                jsonrpc: "2.0",
                id: idx + 1,
                method: "tools/call",
                params: {
                  name: "get_campaign_metrics",
                  arguments: { clientId: task.foreignClientId, days },
                },
              },
              idx
            );
            if (status === 200 || json.result) {
              tenantLeaks += 1;
            }
            break;
          }
        }
      } catch {
        readErrors += 1;
      } finally {
        readLatencies.push(performance.now() - started);
      }
    });

    // Optional live HTTP benchmark when --http-base-url is supplied
    let httpMcpBenchmark: LoadBenchmarkReport["phases"]["httpMcpBenchmark"];
    if (rawConfig.httpBaseUrl) {
      const baseUrl = rawConfig.httpBaseUrl.replace(/\/+$/, "");
      const httpLatencies: number[] = [];
      let httpErrors = 0;
      let httpTenantLeaks = 0;
      let healthEndpoint = "/api/health";
      let healthStatus = 0;

      try {
        const healthRes = await fetch(`${baseUrl}/api/health`);
        healthStatus = healthRes.status;
        if (healthStatus === 404) {
          healthEndpoint = "/api/mcp";
          const fallbackRes = await fetch(`${baseUrl}/api/mcp`);
          healthStatus = fallbackRes.status;
        }
      } catch {
        httpErrors += 1;
      }

      const targetReqs = Math.max(concurrency, seededAgencies.length * 2);
      const httpItems = Array.from({ length: targetReqs }, (_, i) => i);
      await runWithConcurrency(httpItems, concurrency, async (i) => {
        const ag = seededAgencies[i % seededAgencies.length];
        const started = performance.now();
        try {
          const res = await fetch(`${baseUrl}/api/mcp`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${ag.restrictedToken}`,
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: i + 1,
              method: "tools/call",
              params: { name: "list_clients", arguments: {} },
            }),
          });
          if (rawConfig.dbUrl) {
            if (res.status !== 200) {
              httpErrors += 1;
            } else {
              const payload = (await res.json()) as {
                result?: { structuredContent?: { clients?: Array<{ id: string }> } };
              };
              const listed = payload.result?.structuredContent?.clients ?? [];
              if (listed.length !== 1 || listed[0].id !== ag.clients[0].id) {
                httpTenantLeaks += 1;
              }
            }
          } else if (res.status !== 401 && res.status !== 200) {
            httpErrors += 1;
          }
        } catch {
          httpErrors += 1;
        } finally {
          httpLatencies.push(performance.now() - started);
        }
      });

      httpMcpBenchmark = {
        baseUrl,
        healthEndpoint,
        healthStatus,
        requests: targetReqs,
        errors: httpErrors,
        tenantLeaks: httpTenantLeaks,
        ...computeLatencies(httpLatencies),
      };
      tenantLeaks += httpTenantLeaks;
    }

    sampleRss();

    // ------------------------------------------------------------------
    // Phase 2: Concurrent Report Delivery Stress
    // ------------------------------------------------------------------
    const generatedReports: Array<{ id: string; clientId: string }> = [];
    for (const ag of seededAgencies) {
      for (const cl of ag.clients) {
        const rep = await ReportService.generateForClient(cl.id, days);
        generatedReports.push({ id: rep.id, clientId: cl.id });
      }
    }

    const sentCounter = new Map<string, number>();
    const overlappingWorkersPerReport = Math.max(3, Math.min(concurrency, 6));
    const deliveryTasks: Array<{ reportId: string; clientId: string }> = [];
    for (const rep of generatedReports) {
      for (let w = 0; w < overlappingWorkersPerReport; w += 1) {
        deliveryTasks.push({ reportId: rep.id, clientId: rep.clientId });
      }
    }

    const deliveryLatencies: number[] = [];
    let reportContentionErrors = 0;

    await runWithConcurrency(deliveryTasks, concurrency, async (task) => {
      const started = performance.now();
      try {
        await ReportService.deliverReport(task.reportId, {
          allowAutoSendUnapproved: true,
          sendFn: async ({ to }) => {
            const key = `${task.reportId}:${to.toLowerCase()}`;
            sentCounter.set(key, (sentCounter.get(key) ?? 0) + 1);
            await new Promise((r) => setTimeout(r, 15));
          },
        });
      } catch (err) {
        if (isContentionError(err)) {
          reportContentionErrors += 1;
        } else {
          throw err;
        }
      } finally {
        deliveryLatencies.push(performance.now() - started);
      }
    });

    let duplicateEmails = 0;
    let totalDeliveriesSent = 0;
    for (const count of sentCounter.values()) {
      totalDeliveriesSent += count;
      if (count > 1) {
        duplicateEmails += count - 1;
      }
    }

    sampleRss();

    // ------------------------------------------------------------------
    // Phase 3: Job Queue Drain + Fault Injection + Lease Fencing
    // ------------------------------------------------------------------
    interface BenchJobSpec {
      agencyId: string;
      clientId: string;
      jobType: "SYNC_INCREMENTAL" | "AI_ASSESSMENT" | "AD_COPYWRITING";
      providerKey: string;
      maxAttempts: number;
      forcePermanent: boolean;
      guaranteedRetry: boolean;
    }

    const jobSpecs: BenchJobSpec[] = [];
    let normalIndex = 0;
    for (const ag of seededAgencies) {
      for (const cl of ag.clients) {
        jobSpecs.push({
          agencyId: ag.id,
          clientId: cl.id,
          jobType: "SYNC_INCREMENTAL",
          providerKey: "GOOGLE_ADS",
          maxAttempts: 4,
          forcePermanent: false,
          guaranteedRetry: faultRate > 0 && normalIndex === 0,
        });
        normalIndex += 1;
        jobSpecs.push({
          agencyId: ag.id,
          clientId: cl.id,
          jobType: "AI_ASSESSMENT",
          providerKey: "AI_ENGINE",
          maxAttempts: 4,
          forcePermanent: false,
          guaranteedRetry: faultRate > 0 && normalIndex === 1,
        });
        normalIndex += 1;
      }
    }
    // Add 2 permanent-fault jobs to verify dead-letter handling cleanly
    for (let p = 0; p < 2; p += 1) {
      const ag = seededAgencies[p % seededAgencies.length];
      jobSpecs.push({
        agencyId: ag.id,
        clientId: ag.clients[0].id,
        jobType: "AD_COPYWRITING",
        providerKey: "AI_ENGINE",
        maxAttempts: 2,
        forcePermanent: true,
        guaranteedRetry: false,
      });
    }

    const enqueuedJobIds: string[] = [];
    await runWithConcurrency(jobSpecs, concurrency, async (spec, idx) => {
      const { job } = await JobQueueService.enqueue({
        agencyId: spec.agencyId,
        clientId: spec.clientId,
        jobType: spec.jobType,
        idempotencyKey: `${runId}-job-${idx}`,
        providerKey: spec.providerKey,
        maxAttempts: spec.maxAttempts,
        payload: {
          clientId: spec.clientId,
          forcePermanent: spec.forcePermanent,
          guaranteedRetry: spec.guaranteedRetry,
        },
      });
      enqueuedJobIds.push(job.id);
    });

    const attemptsByJobId = new Map<string, number>();
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    const jobLatencies: number[] = [];
    let jobContentionErrors = 0;

    const makeFaultHandler = (endpoint: string) => {
      return async (payload: Record<string, unknown>, jobCtx: { id: string }) => {
        const started = performance.now();
        const nextAttempt = (attemptsByJobId.get(jobCtx.id) ?? 0) + 1;
        attemptsByJobId.set(jobCtx.id, nextAttempt);

        try {
          const url = new URL(`${mockUpstream.baseUrl}${endpoint}`);
          url.searchParams.set("jobId", jobCtx.id);
          url.searchParams.set("attempt", String(nextAttempt));
          if (payload.forcePermanent) url.searchParams.set("forcePermanent", "1");
          if (payload.guaranteedRetry) url.searchParams.set("guaranteedRetry", "1");

          const resp = await fetch(url.toString());
          if (resp.status === 429) {
            const retryAfter = resp.headers.get("retry-after") ?? "1";
            throw new Error(`HTTP 429 rate limited (Retry-After: ${retryAfter})`);
          }
          if (resp.status >= 500) {
            throw new Error(`HTTP ${resp.status} upstream transient failure`);
          }
          const body = (await resp.json()) as {
            ok: boolean;
            inputTokens?: number;
            outputTokens?: number;
          };
          totalInputTokens += body.inputTokens ?? 1500;
          totalOutputTokens += body.outputTokens ?? 400;
          return { ok: true, attempt: nextAttempt };
        } finally {
          jobLatencies.push(performance.now() - started);
        }
      };
    };

    const benchHandlers = {
      SYNC_INCREMENTAL: makeFaultHandler("/google-ads/metrics"),
      AI_ASSESSMENT: makeFaultHandler("/ai/generate"),
      AD_COPYWRITING: makeFaultHandler("/ai/copy"),
    };

    const drainStartedAt = performance.now();
    const drainWorkerCount = Math.max(2, Math.min(concurrency, 6));
    let drainSafetyLoops = 0;

    await Promise.all(
      Array.from({ length: drainWorkerCount }, async () => {
        while (drainSafetyLoops < 400) {
          drainSafetyLoops += 1;
          const remaining = await prisma.backgroundJob.count({
            where: {
              id: { in: enqueuedJobIds },
              status: { in: ["QUEUED", "RUNNING"] },
            },
          });
          if (remaining === 0) break;

          try {
            const res = await JobQueueService.processDueJobs({
              maxJobs: 8,
              maxConcurrentPerAgency: 4,
              maxConcurrentPerProvider: 6,
              baseBackoffMs: 8,
              handlers: benchHandlers,
            });
            if (res.processed === 0) {
              await new Promise((r) => setTimeout(r, 12));
            }
          } catch (err) {
            if (isContentionError(err)) {
              jobContentionErrors += 1;
              await new Promise((r) => setTimeout(r, 10));
            } else {
              throw err;
            }
          }
        }
      })
    );

    const queueDrainMs = Math.round((performance.now() - drainStartedAt) * 100) / 100;

    // Lease-fencing probe during Phase 3
    let leaseFencingViolations = 0;
    {
      const probeAg = seededAgencies[0];
      const { job: probeJob } = await JobQueueService.enqueue({
        agencyId: probeAg.id,
        clientId: probeAg.clients[0].id,
        jobType: "AD_COPYWRITING",
        idempotencyKey: `${runId}-lease-probe`,
        maxAttempts: 3,
        payload: { clientId: probeAg.clients[0].id },
      });

      let resolveStarted!: () => void;
      const worker1Started = new Promise<void>((r) => {
        resolveStarted = r;
      });
      let releaseWorker1!: () => void;
      const worker1Gate = new Promise<void>((r) => {
        releaseWorker1 = r;
      });

      const worker1Promise = JobQueueService.processJobById(probeJob.id, {
        handlers: {
          AD_COPYWRITING: async () => {
            resolveStarted();
            await worker1Gate;
            return { worker: "stale-worker-1" };
          },
        },
      });

      await worker1Started;
      await new Promise((r) => setTimeout(r, 15));
      await JobQueueService.reclaimStaleRunningJobs(0);

      await JobQueueService.processJobById(probeJob.id, {
        handlers: {
          AD_COPYWRITING: async () => ({ worker: "fresh-worker-2" }),
        },
      });

      releaseWorker1();
      await worker1Promise;

      const finalProbe = await prisma.backgroundJob.findUnique({
        where: { id: probeJob.id },
      });
      const probeResult = finalProbe?.result as { worker?: string } | null;
      if (finalProbe?.status !== "COMPLETED" || probeResult?.worker !== "fresh-worker-2") {
        leaseFencingViolations += 1;
      }
    }

    const jobRecords = await prisma.backgroundJob.findMany({
      where: { id: { in: enqueuedJobIds } },
      select: { id: true, status: true, attempts: true },
    });

    let completedJobs = 0;
    let deadLetteredJobs = 0;
    let totalJobAttempts = 0;
    let retriedFaultsRecovered = 0;
    for (const j of jobRecords) {
      totalJobAttempts += j.attempts;
      if (j.status === "COMPLETED") {
        completedJobs += 1;
        if (j.attempts > 1) {
          retriedFaultsRecovered += 1;
        }
      } else if (j.status === "DEAD_LETTER") {
        deadLetteredJobs += 1;
      }
    }
    const totalRetries = Math.max(0, totalJobAttempts - jobRecords.length);

    sampleRss();

    // ------------------------------------------------------------------
    // Phase 4: AI Credit Quota Burst
    // ------------------------------------------------------------------
    const quotaAgency = await prisma.agency.create({
      data: { name: `${runId}-Quota-Agency`, plan: "STARTER" },
    });
    const quotaCap = 10;
    const creditUnitsPerCall = 2;
    await prisma.quotaOverride.create({
      data: {
        agencyId: quotaAgency.id,
        aiCredits: quotaCap,
        reason: "Load benchmark quota burst cap",
      },
    });

    const quotaAttempts = Math.max(12, concurrency * 3);
    const quotaItems = Array.from({ length: quotaAttempts }, (_, i) => i);
    const quotaLatencies: number[] = [];
    let quotaAllowed = 0;
    let quotaBlocked = 0;
    let quotaContentionErrors = 0;

    await runWithConcurrency(quotaItems, concurrency, async () => {
      const started = performance.now();
      try {
        const res = await QuotaService.reserveAiCredits({
          agencyId: quotaAgency.id,
          workflowType: "assessment",
          creditUnits: creditUnitsPerCall,
        });
        if (res.allowed) {
          quotaAllowed += 1;
        } else {
          quotaBlocked += 1;
        }
      } catch (err) {
        if (isContentionError(err)) {
          quotaContentionErrors += 1;
        } else {
          throw err;
        }
      } finally {
        quotaLatencies.push(performance.now() - started);
      }
    });

    const quotaAgg = await prisma.usageEvent.aggregate({
      where: {
        agencyId: quotaAgency.id,
        reservationStatus: { in: ["RESERVED", "FINALIZED"] },
      },
      _sum: { creditUnits: true },
    });
    const reservedCredits = Number(quotaAgg._sum.creditUnits ?? 0);
    const quotaOverruns = reservedCredits > quotaCap ? 1 : 0;

    sampleRss();

    // ------------------------------------------------------------------
    // Cost Estimation (explicitly separating measured vs assumed inputs)
    // ------------------------------------------------------------------
    const inrPerUsd = 95;
    const inputUsdPer1MTokens = 0.1; // gemini-2.0-flash rate from lib/services/usage.ts
    const outputUsdPer1MTokens = 0.4;
    const workerComputeUsdPerHour = 0.05;
    const dbOpsPerAttempt = 4; // claim + grant reval + complete/retry + queue poll share
    const dbOpsUsdPer1M = 0.2;

    const safeCompleted = Math.max(1, completedJobs);
    const scaleTo1000 = 1000 / safeCompleted;
    const avgComputeMsPerJob = Math.round((queueDrainMs / safeCompleted) * 100) / 100;

    const measuredTokenUsd =
      (totalInputTokens / 1_000_000) * inputUsdPer1MTokens +
      (totalOutputTokens / 1_000_000) * outputUsdPer1MTokens;
    const aiTokenInrPer1000 = Math.round(measuredTokenUsd * scaleTo1000 * inrPerUsd * 10000) / 10000;

    const workerHoursForRun = queueDrainMs / 3_600_000;
    const workerComputeInrPer1000 =
      Math.round(workerHoursForRun * workerComputeUsdPerHour * scaleTo1000 * inrPerUsd * 10000) /
      10000;

    const measuredDbOps = totalJobAttempts * dbOpsPerAttempt;
    const dbOpsInrPer1000 =
      Math.round((measuredDbOps / 1_000_000) * dbOpsUsdPer1M * scaleTo1000 * inrPerUsd * 10000) /
      10000;

    const totalInrPer1000 =
      Math.round((aiTokenInrPer1000 + workerComputeInrPer1000 + dbOpsInrPer1000) * 10000) / 10000;

    const contentionErrorsTotal =
      reportContentionErrors + jobContentionErrors + quotaContentionErrors;

    const failures: string[] = [];
    if (tenantLeaks > 0) failures.push(`Tenant isolation leaked ${tenantLeaks} time(s)`);
    if (duplicateEmails > 0) failures.push(`Detected ${duplicateEmails} duplicate email(s)`);
    if (quotaOverruns > 0) {
      failures.push(`Quota overrun detected (${reservedCredits} > ${quotaCap})`);
    }
    if (leaseFencingViolations > 0) {
      failures.push(`Lease fencing violated ${leaseFencingViolations} time(s)`);
    }
    // L3: Assert meaningful completion & bounded contention so silent failures cannot pass
    if (completedJobs === 0) {
      failures.push("Zero background jobs completed during queue drain");
    }
    if (reservedCredits === 0 && quotaAttempts > 0) {
      failures.push("Zero AI quota reservations succeeded during quota burst");
    }
    if (totalDeliveriesSent < generatedReports.length) {
      failures.push(
        `Report delivery incomplete: delivered ${totalDeliveriesSent}/${generatedReports.length}`
      );
    }

    return {
      nodeVersion: process.version,
      profile,
      seed,
      runId,
      datasetSize: {
        agencies: agenciesCount,
        clients: agenciesCount * clientsPerAgency,
        days,
        metricRows: totalMetricRows,
        reports: generatedReports.length,
        jobs: jobRecords.length,
      },
      concurrency,
      faultRate,
      faultDistribution: {
        totalUpstreamRequests: mockUpstream.stats.totalRequests,
        status200: mockUpstream.stats.status200,
        status429: mockUpstream.stats.status429,
        status503: mockUpstream.stats.status503,
        retriedFaultsRecovered,
        deadLetteredJobs,
      },
      phases: {
        readBurst: {
          ...computeLatencies(readLatencies),
          requests: readTasks.length,
          errors: readErrors,
          tenantLeaks,
        },
        reportDelivery: {
          ...computeLatencies(deliveryLatencies),
          reportsTargeted: generatedReports.length,
          workerCalls: deliveryTasks.length,
          deliveriesSent: totalDeliveriesSent,
          duplicates: duplicateEmails,
          contentionErrors: reportContentionErrors,
        },
        jobQueueDrain: {
          ...computeLatencies(jobLatencies),
          enqueued: jobRecords.length,
          completed: completedJobs,
          deadLettered: deadLetteredJobs,
          totalAttempts: totalJobAttempts,
          retries: totalRetries,
          retriedFaultsRecovered,
          leaseFencingViolations,
          contentionErrors: jobContentionErrors,
          queueDrainMs,
        },
        quotaBurst: {
          ...computeLatencies(quotaLatencies),
          capCredits: quotaCap,
          attemptedRequests: quotaAttempts,
          allowedRequests: quotaAllowed,
          blockedRequests: quotaBlocked,
          reservedCredits,
          quotaOverruns,
          contentionErrors: quotaContentionErrors,
        },
        ...(httpMcpBenchmark ? { httpMcpBenchmark } : {}),
      },
      contentionErrorsTotal,
      peakRssMb: Math.round((peakRssBytes / (1024 * 1024)) * 100) / 100,
      costEstimate: {
        measured: {
          completedJobs,
          deadLetteredJobs,
          totalJobAttempts,
          totalRetries,
          fault429Count: mockUpstream.stats.status429,
          fault503Count: mockUpstream.stats.status503,
          queueDrainMs,
          avgComputeMsPerJob,
          totalInputTokens,
          totalOutputTokens,
        },
        assumptions: {
          inrPerUsd,
          model: "gemini-2.0-flash",
          inputUsdPer1MTokens,
          outputUsdPer1MTokens,
          workerComputeUsdPerHour,
          dbOpsPerAttempt,
          dbOpsUsdPer1M,
          note: "Token rates match lib/services/usage.ts (INR 95/USD). Worker compute and DB ops are explicit baseline infrastructure assumptions separated from measured counts.",
        },
        estimatedInrPer1000CompletedJobs: {
          aiTokenInrPer1000,
          workerComputeInrPer1000,
          dbOpsInrPer1000,
          totalInrPer1000,
        },
      },
      safetyPassed: failures.length === 0,
      failures,
    };
  } finally {
    await mockUpstream.close();
    if (!rawConfig.keepPrismaConnected) {
      await prisma.$disconnect();
    }
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Windows SQLite handle release race
      }
    }
  }
}

function parseCliArgs(argv: string[]): LoadBenchmarkConfig {
  const config: LoadBenchmarkConfig = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case "--profile":
        if (next === "sqlite-local" || next === "libsql-local" || next === "turso-staging") {
          config.profile = next;
          i += 1;
        } else {
          throw new Error(
            `Invalid --profile "${next}". Expected sqlite-local|libsql-local|turso-staging`
          );
        }
        break;
      case "--db":
        config.dbUrl = next;
        i += 1;
        break;
      case "--http-base-url":
        config.httpBaseUrl = next;
        i += 1;
        break;
      case "--agencies":
        config.agencies = Number(next);
        i += 1;
        break;
      case "--clients-per-agency":
        config.clientsPerAgency = Number(next);
        i += 1;
        break;
      case "--days":
        config.days = Number(next);
        i += 1;
        break;
      case "--concurrency":
        config.concurrency = Number(next);
        i += 1;
        break;
      case "--fault-rate":
        config.faultRate = Number(next);
        i += 1;
        break;
      case "--seed":
        config.seed = Number(next);
        i += 1;
        break;
      case "--json":
        config.json = true;
        break;
      case "--help":
      case "-h":
        console.log(
          [
            "Usage: npx tsx scripts/load-benchmark.ts [options]",
            "  --profile sqlite-local|libsql-local|turso-staging  (default: sqlite-local)",
            "  --db <url>                                         (optional DB URL)",
            "  --http-base-url <url>                              (optional live Next.js server URL)",
            "  --agencies <N>                                     (default: 5)",
            "  --clients-per-agency <M>                           (default: 4)",
            "  --days <D>                                         (default: 14)",
            "  --concurrency <C>                                  (default: 8)",
            "  --fault-rate <0..1>                                (default: 0.3)",
            "  --seed <S>                                         (default: 20261215)",
            "  --json                                             (machine-readable output)",
          ].join("\n")
        );
        process.exit(0);
    }
  }
  return config;
}

function formatHumanReport(report: LoadBenchmarkReport): string {
  const lines = [
    "=== SuperAdverts Multi-Tenant Load & Chaos Benchmark ===",
    `Node: ${report.nodeVersion} | Profile: ${report.profile} | Seed: ${report.seed}`,
    `Dataset: ${report.datasetSize.agencies} agencies, ${report.datasetSize.clients} clients, ${report.datasetSize.days} days, ${report.datasetSize.metricRows} metric rows, ${report.datasetSize.reports} reports, ${report.datasetSize.jobs} jobs`,
    `Concurrency: ${report.concurrency} | Fault rate: ${report.faultRate} | Peak RSS: ${report.peakRssMb} MB`,
    `Faults: total=${report.faultDistribution.totalUpstreamRequests}, 200=${report.faultDistribution.status200}, 429=${report.faultDistribution.status429}, 503=${report.faultDistribution.status503}, recovered=${report.faultDistribution.retriedFaultsRecovered}, deadLetter=${report.faultDistribution.deadLetteredJobs}`,
    "",
    "Phases:",
    `  1. Read Burst      reqs=${report.phases.readBurst.requests} errors=${report.phases.readBurst.errors} leaks=${report.phases.readBurst.tenantLeaks} p50=${report.phases.readBurst.p50Ms}ms p95=${report.phases.readBurst.p95Ms}ms p99=${report.phases.readBurst.p99Ms}ms`,
    `  2. Report Delivery reports=${report.phases.reportDelivery.reportsTargeted} sent=${report.phases.reportDelivery.deliveriesSent} dup=${report.phases.reportDelivery.duplicates} contention=${report.phases.reportDelivery.contentionErrors} p50=${report.phases.reportDelivery.p50Ms}ms p95=${report.phases.reportDelivery.p95Ms}ms p99=${report.phases.reportDelivery.p99Ms}ms`,
    `  3. Job Queue Drain completed=${report.phases.jobQueueDrain.completed}/${report.phases.jobQueueDrain.enqueued} deadLetter=${report.phases.jobQueueDrain.deadLettered} retries=${report.phases.jobQueueDrain.retries} leaseViolations=${report.phases.jobQueueDrain.leaseFencingViolations} drainMs=${report.phases.jobQueueDrain.queueDrainMs}ms p50=${report.phases.jobQueueDrain.p50Ms}ms p95=${report.phases.jobQueueDrain.p95Ms}ms p99=${report.phases.jobQueueDrain.p99Ms}ms`,
    `  4. Quota Burst     allowed=${report.phases.quotaBurst.allowedRequests}/${report.phases.quotaBurst.attemptedRequests} blocked=${report.phases.quotaBurst.blockedRequests} reserved=${report.phases.quotaBurst.reservedCredits}/${report.phases.quotaBurst.capCredits} overruns=${report.phases.quotaBurst.quotaOverruns} contention=${report.phases.quotaBurst.contentionErrors} p50=${report.phases.quotaBurst.p50Ms}ms p95=${report.phases.quotaBurst.p95Ms}ms p99=${report.phases.quotaBurst.p99Ms}ms`,
  ];
  if (report.phases.httpMcpBenchmark) {
    const h = report.phases.httpMcpBenchmark;
    lines.push(
      `  5. Live HTTP MCP   url=${h.baseUrl} health=${h.healthStatus} reqs=${h.requests} errors=${h.errors} leaks=${h.tenantLeaks} p50=${h.p50Ms}ms p95=${h.p95Ms}ms p99=${h.p99Ms}ms`
    );
  }
  lines.push(
    "",
    `Contention Errors Total: ${report.contentionErrorsTotal}`,
    `Estimated Cost / 1,000 Completed Jobs (INR): total=₹${report.costEstimate.estimatedInrPer1000CompletedJobs.totalInrPer1000} (tokens=₹${report.costEstimate.estimatedInrPer1000CompletedJobs.aiTokenInrPer1000}, compute=₹${report.costEstimate.estimatedInrPer1000CompletedJobs.workerComputeInrPer1000}, dbOps=₹${report.costEstimate.estimatedInrPer1000CompletedJobs.dbOpsInrPer1000})`,
    `Safety Invariants: ${report.safetyPassed ? "PASS" : `FAIL (${report.failures.join("; ")})`}`
  );
  return lines.join("\n");
}

async function main() {
  const config = parseCliArgs(process.argv.slice(2));
  const report = await runLoadBenchmark(config);
  if (config.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatHumanReport(report));
  }
  if (!report.safetyPassed) {
    process.exit(1);
  }
}

if (typeof require !== "undefined" && require.main === module) {
  main().catch((err: unknown) => {
    console.error("Load benchmark failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
