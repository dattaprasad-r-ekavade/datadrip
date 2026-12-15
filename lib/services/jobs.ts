import { createHash, randomUUID } from "node:crypto";
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SyncService } from "@/lib/services/sync";
import { ReportService } from "@/lib/services/report";
import { ProviderAuthService } from "@/lib/services/provider-auth";
import { CampaignAssessmentService } from "@/lib/services/assessment";
import { ResearchService } from "@/lib/services/research";
import { CopywritingService } from "@/lib/services/copywriting";
import { QuotaService } from "@/lib/services/quotas";
import { parseClientScope } from "@/lib/auth/context";

export type JobType =
  | "SYNC_BACKFILL"
  | "SYNC_INCREMENTAL"
  | "TOKEN_REFRESH"
  | "GENERATE_REPORT"
  | "DELIVER_REPORT"
  | "AI_ASSESSMENT"
  | "SOURCED_RESEARCH"
  | "AD_COPYWRITING"
  | "KEYWORD_DISCOVERY"
  | "DATA_PURGE";

export type JobStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "DEAD_LETTER";

export interface EnqueueJobInput {
  agencyId?: string | null;
  clientId?: string | null;
  jobType: JobType;
  idempotencyKey?: string;
  providerKey?: string | null;
  grantId?: string | null;
  reservationId?: string | null;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
  runAfter?: Date;
}

export class JobLeaseLostError extends Error {
  constructor(jobId: string) {
    super(`Worker lost active lease for job ${jobId}`);
    this.name = "JobLeaseLostError";
  }
}

export interface JobContext {
  id: string;
  agencyId: string | null;
  clientId: string | null;
  grantId: string | null;
  reservationId: string | null;
  leaseToken: string | null;
  /**
   * H5: Verifies this worker still owns the active leaseToken before committing durable side effects.
   */
  assertLeaseActive: () => Promise<void>;
}

export type JobHandlerMap = Partial<
  Record<JobType, (payload: Record<string, unknown>, job: JobContext) => Promise<unknown>>
>;

const BASE_BACKOFF_MS = 30_000;
const STALE_LEASE_MS = 10 * 60 * 1000;

const TENANT_SCOPED_JOB_TYPES = new Set<JobType>([
  "SYNC_BACKFILL",
  "SYNC_INCREMENTAL",
  "GENERATE_REPORT",
  "DELIVER_REPORT",
  "AI_ASSESSMENT",
  "SOURCED_RESEARCH",
  "AD_COPYWRITING",
  "KEYWORD_DISCOVERY",
  "DATA_PURGE",
]);

export function scopeIdempotencyKey(
  agencyId: string | null | undefined,
  jobType: JobType,
  rawKey: string | undefined,
  extra?: { clientId?: string | null; grantId?: string | null }
): string | null {
  if (!rawKey) return null;
  const parts = [
    agencyId ? `ag:${agencyId}` : "sys",
    jobType,
    extra?.clientId ? `cl:${extra.clientId}` : "cl:*",
    extra?.grantId ? `gr:${extra.grantId}` : "gr:*",
    rawKey,
  ];
  return parts.join(":");
}

function payloadFingerprint(payload: Record<string, unknown> | undefined): string {
  return createHash("sha256")
    .update(JSON.stringify(payload ?? {}))
    .digest("hex")
    .slice(0, 24);
}

async function assertClientBelongsToAgency(
  clientId: string,
  agencyId: string | null,
  requireAgency = true
) {
  if (requireAgency && !agencyId) {
    throw new Error("Tenant agency ownership is required for this job");
  }
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { id: true, agencyId: true },
  });
  if (!client) {
    throw new Error("Client not found");
  }
  if (agencyId && client.agencyId !== agencyId) {
    throw new Error("Cross-agency job execution denied");
  }
  return client;
}

async function assertReportBelongsToAgency(reportId: string, agencyId: string | null) {
  if (!agencyId) {
    throw new Error("Tenant agency ownership is required for report delivery");
  }
  const report = await prisma.report.findUnique({
    where: { id: reportId },
    select: { id: true, clientId: true, client: { select: { agencyId: true } } },
  });
  if (!report) {
    throw new Error("Report not found");
  }
  if (report.client.agencyId !== agencyId) {
    throw new Error("Cross-agency report job denied");
  }
  return report;
}

/**
 * Revalidates an MCP grant at worker execution time (catching revocation/expiry between enqueue and run).
 */
async function revalidateJobGrant(job: JobContext): Promise<void> {
  if (!job.grantId) return;

  const token = await prisma.mcpApiToken.findUnique({
    where: { id: job.grantId },
    select: {
      id: true,
      agencyId: true,
      revokedAt: true,
      expiresAt: true,
      clientScopeMode: true,
      allowedClientIds: true,
    },
  });

  if (!token) {
    throw new Error("Authorizing MCP grant no longer exists");
  }
  if (token.revokedAt) {
    throw new Error("Authorizing MCP grant has been revoked");
  }
  if (token.expiresAt <= new Date()) {
    throw new Error("Authorizing MCP grant has expired");
  }
  if (job.agencyId && token.agencyId !== job.agencyId) {
    throw new Error("Authorizing MCP grant agency mismatch");
  }
  if (job.clientId) {
    const scope = parseClientScope(token.clientScopeMode, token.allowedClientIds);
    if (scope.mode === "RESTRICTED" && !scope.clientIds.includes(job.clientId)) {
      throw new Error("Client is outside authorizing MCP grant scope");
    }
  }
}

export const DEFAULT_JOB_HANDLERS: JobHandlerMap = {
  SYNC_INCREMENTAL: async (payload, job) => {
    const clientId = job.clientId ?? String(payload.clientId ?? "");
    await assertClientBelongsToAgency(clientId, job.agencyId);
    const summary = await SyncService.syncClient(clientId, { days: Number(payload.days ?? 7) });
    if (!summary.meta.success || !summary.google.success) {
      throw new Error(
        [summary.google.error, summary.meta.error].filter(Boolean).join(" | ") || "Ad sync failed"
      );
    }
    return summary;
  },
  SYNC_BACKFILL: async (payload, job) => {
    const clientId = job.clientId ?? String(payload.clientId ?? "");
    await assertClientBelongsToAgency(clientId, job.agencyId);
    const summary = await SyncService.syncClient(clientId, { days: Number(payload.days ?? 30) });
    if (!summary.meta.success || !summary.google.success) {
      throw new Error(
        [summary.google.error, summary.meta.error].filter(Boolean).join(" | ") ||
          "Ad backfill failed"
      );
    }
    return summary;
  },
  TOKEN_REFRESH: async (payload, job) => {
    const authorizationId = String(payload.authorizationId ?? "");
    const auth = await prisma.providerAuthorization.findUnique({
      where: { id: authorizationId },
      select: { id: true, agencyId: true, provider: true },
    });
    if (!auth) throw new Error("Authorization not found");
    if (job.agencyId && auth.agencyId !== job.agencyId) {
      throw new Error("Cross-agency token refresh denied");
    }
    if (auth.provider === "META") {
      return ProviderAuthService.inspectAndUpdateMetaAuthorization(auth.id);
    }
    await ProviderAuthService.ensureValidGoogleToken(auth.id, { forceRefresh: true });
    return { refreshed: true, authorizationId: auth.id };
  },
  GENERATE_REPORT: async (payload, job) => {
    const clientId = job.clientId ?? String(payload.clientId ?? "");
    await assertClientBelongsToAgency(clientId, job.agencyId);
    const days = Number(payload.days ?? 7);
    const report = await ReportService.generateForClient(clientId, days, {
      reuseExistingForPeriod: Boolean(payload.reuseExistingForPeriod ?? true),
    });
    return { reportId: report.id, status: report.status };
  },
  DELIVER_REPORT: async (payload, job) => {
    const reportId = String(payload.reportId ?? "");
    await assertReportBelongsToAgency(reportId, job.agencyId);
    const delivery = await ReportService.deliverReport(reportId, {
      allowAutoSendUnapproved: Boolean(payload.allowAutoSendUnapproved),
    });
    if (delivery.failed > 0) {
      throw new Error(
        `Report delivery failed for ${delivery.failed} recipient(s): ${delivery.failures
          .map((f) => `${f.recipient} (${f.reason})`)
          .join("; ")}`
      );
    }
    return delivery;
  },
  AI_ASSESSMENT: async (payload, job) => {
    const clientId = job.clientId ?? String(payload.clientId ?? "");
    const client = await assertClientBelongsToAgency(clientId, job.agencyId);
    await job.assertLeaseActive();
    const res = await CampaignAssessmentService.runGroundedAssessment({
      clientId: client.id,
      agencyId: client.agencyId,
      userId: typeof payload.userId === "string" ? payload.userId : null,
      days: Number(payload.days ?? 7),
      reservationId: job.reservationId ?? undefined,
    });
    return { insightId: res.insight.id };
  },
  SOURCED_RESEARCH: async (payload, job) => {
    const clientId = job.clientId ?? String(payload.clientId ?? "");
    const client = await assertClientBelongsToAgency(clientId, job.agencyId);
    const topic = String(payload.topic ?? "");
    const sourceUrls = Array.isArray(payload.sourceUrls) ? payload.sourceUrls.map(String) : [];
    await job.assertLeaseActive();
    const res = await ResearchService.runSourcedBrief({
      agencyId: client.agencyId,
      clientId: client.id,
      userId: typeof payload.userId === "string" ? payload.userId : null,
      topic,
      sourceUrls,
      reservationId: job.reservationId ?? undefined,
    });
    return { briefId: res.brief.id, sourceCount: res.brief.sources.length };
  },
  AD_COPYWRITING: async (payload, job) => {
    const clientId = job.clientId ?? String(payload.clientId ?? "");
    const client = await assertClientBelongsToAgency(clientId, job.agencyId);
    await job.assertLeaseActive();
    const res = await CopywritingService.createDraft({
      agencyId: client.agencyId,
      clientId: client.id,
      channel: (payload.channel === "META" ? "META" : "GOOGLE") as Platform,
      brief: String(payload.brief ?? ""),
      language: typeof payload.language === "string" ? payload.language : undefined,
      targetKeywords: typeof payload.targetKeywords === "string" ? payload.targetKeywords : undefined,
      offer: typeof payload.offer === "string" ? payload.offer : undefined,
      targetAudience: typeof payload.targetAudience === "string" ? payload.targetAudience : undefined,
    });
    if (job.reservationId) {
      await QuotaService.finalizeReservation(job.reservationId, {
        workflowType: "copywriting",
      });
    }
    return { draftId: res.draft.id, valid: res.validation.valid };
  },
  KEYWORD_DISCOVERY: async (payload, job) => {
    const clientId = job.clientId ?? String(payload.clientId ?? "");
    const client = await assertClientBelongsToAgency(clientId, job.agencyId);
    await job.assertLeaseActive();
    const { KeywordDiscoveryService } = await import("@/lib/services/keywords");
    const result = await KeywordDiscoveryService.runDiscoveryJob({
      agencyId: client.agencyId,
      clientId: client.id,
      userId: typeof payload.userId === "string" ? payload.userId : null,
      seedKeywords: Array.isArray(payload.seedKeywords) ? payload.seedKeywords.map(String) : [],
      language: typeof payload.language === "string" ? payload.language : "English",
      geography: typeof payload.geography === "string" ? payload.geography : "India",
      reservationId: job.reservationId ?? undefined,
    });
    return result;
  },
  DATA_PURGE: async (payload, job) => {
    const clientId = job.clientId ?? String(payload.clientId ?? "");
    const client = await assertClientBelongsToAgency(clientId, job.agencyId);

    // Cancel any other queued jobs for this client so queued work cannot recreate purged data
    await prisma.backgroundJob.updateMany({
      where: {
        clientId,
        id: { not: job.id },
        status: "QUEUED",
      },
      data: {
        status: "DEAD_LETTER",
        completedAt: new Date(),
        lastError: "Cancelled by client DATA_PURGE",
      },
    });

    await prisma.$transaction([
      prisma.campaignMetric.deleteMany({ where: { clientId } }),
      prisma.reportDelivery.deleteMany({ where: { clientId } }),
      prisma.report.deleteMany({ where: { clientId } }),
      prisma.insight.deleteMany({ where: { clientId } }),
      prisma.adAccountLink.deleteMany({ where: { clientId } }),
      prisma.metaAccount.deleteMany({ where: { clientId } }),
      prisma.googleAccount.deleteMany({ where: { clientId } }),
      prisma.adCopyDraft.deleteMany({ where: { clientId } }),
      prisma.brandVoiceProfile.deleteMany({ where: { clientId } }),
      prisma.researchBrief.deleteMany({ where: { clientId } }),
      prisma.keywordIdea.deleteMany({ where: { clientId } }),
      prisma.keywordCluster.deleteMany({ where: { clientId } }),
      prisma.keywordImportBatch.deleteMany({ where: { clientId } }),
      prisma.responseCache.deleteMany({ where: { agencyId: client.agencyId, clientId } }),
      prisma.mcpClientBinding.deleteMany({ where: { agencyId: client.agencyId, clientId } }),
      prisma.client.update({
        where: { id: clientId },
        data: { reportRecipients: null, autoSendReports: false },
      }),
    ]);

    // Remove purged clientId from any restricted MCP token scopes for this agency
    const agencyTokens = await prisma.mcpApiToken.findMany({
      where: { agencyId: client.agencyId, revokedAt: null },
      select: { id: true, allowedClientIds: true },
    });
    for (const token of agencyTokens) {
      if (Array.isArray(token.allowedClientIds) && token.allowedClientIds.includes(clientId)) {
        const filtered = token.allowedClientIds.filter((id) => id !== clientId);
        await prisma.mcpApiToken.update({
          where: { id: token.id },
          data: { allowedClientIds: filtered },
        });
      }
    }

    return { purged: true, clientId };
  },
};

export class JobQueueService {
  static async enqueue(input: EnqueueJobInput) {
    if (TENANT_SCOPED_JOB_TYPES.has(input.jobType) && !input.agencyId) {
      throw new Error(`agencyId is required to enqueue ${input.jobType}`);
    }

    const scopedKey = scopeIdempotencyKey(input.agencyId, input.jobType, input.idempotencyKey, {
      clientId: input.clientId,
      grantId: input.grantId,
    });

    if (scopedKey) {
      const existing = await prisma.backgroundJob.findUnique({
        where: { idempotencyKey: scopedKey },
      });
      if (existing) {
        const existingFp = payloadFingerprint(existing.payload as Record<string, unknown>);
        const incomingFp = payloadFingerprint(input.payload);
        if (existingFp !== incomingFp) {
          throw new Error("Idempotency key reuse conflict: payload does not match existing job");
        }
        return { job: existing, deduplicated: true };
      }
    }

    try {
      const job = await prisma.backgroundJob.create({
        data: {
          agencyId: input.agencyId ?? null,
          clientId: input.clientId ?? null,
          jobType: input.jobType,
          idempotencyKey: scopedKey,
          providerKey: input.providerKey ?? null,
          grantId: input.grantId ?? null,
          reservationId: input.reservationId ?? null,
          status: "QUEUED",
          payload: (input.payload ?? {}) as object,
          maxAttempts: Math.max(1, input.maxAttempts ?? 3),
          runAfter: input.runAfter ?? new Date(),
        },
      });
      return { job, deduplicated: false };
    } catch (error) {
      if (scopedKey) {
        const existing = await prisma.backgroundJob.findUnique({
          where: { idempotencyKey: scopedKey },
        });
        if (existing) {
          return { job: existing, deduplicated: true };
        }
      }
      throw error;
    }
  }

  /**
   * Reclaims stale RUNNING jobs whose worker lease expired, rotating leaseToken to fence stale workers.
   */
  static async reclaimStaleRunningJobs(leaseTimeoutMs = STALE_LEASE_MS) {
    const cutoff = new Date(Date.now() - leaseTimeoutMs);
    const stale = await prisma.backgroundJob.findMany({
      where: {
        status: "RUNNING",
        startedAt: { lt: cutoff },
      },
      select: { id: true, attempts: true, maxAttempts: true, reservationId: true },
    });

    let reclaimed = 0;
    for (const job of stale) {
      const nextStatus = job.attempts >= job.maxAttempts ? "DEAD_LETTER" : "QUEUED";
      const res = await prisma.backgroundJob.updateMany({
        where: { id: job.id, status: "RUNNING", startedAt: { lt: cutoff } },
        data: {
          status: nextStatus,
          leaseToken: null,
          runAfter: new Date(),
          lastError: "Worker lease expired before completion",
          ...(nextStatus === "DEAD_LETTER" ? { completedAt: new Date() } : {}),
        },
      });
      if (res.count > 0) {
        reclaimed += res.count;
        if (nextStatus === "DEAD_LETTER" && job.reservationId) {
          await QuotaService.releaseReservation(job.reservationId);
        }
      }
    }
    return reclaimed;
  }

  static async processJobById(
    jobId: string,
    options?: { baseBackoffMs?: number; handlers?: JobHandlerMap }
  ) {
    const baseBackoffMs = options?.baseBackoffMs ?? BASE_BACKOFF_MS;
    const handlers: JobHandlerMap = { ...DEFAULT_JOB_HANDLERS, ...(options?.handlers ?? {}) };

    const candidate = await prisma.backgroundJob.findUnique({ where: { id: jobId } });
    if (!candidate) {
      throw new Error("Job not found");
    }

    const leaseToken = randomUUID();
    const claimed = await prisma.backgroundJob.updateMany({
      where: { id: candidate.id, status: "QUEUED" },
      data: {
        status: "RUNNING",
        leaseToken,
        startedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) {
      return prisma.backgroundJob.findUnique({ where: { id: jobId } });
    }

    const attemptNum = candidate.attempts + 1;
    const handler = handlers[candidate.jobType as JobType];
    const jobCtx: JobContext = {
      id: candidate.id,
      agencyId: candidate.agencyId,
      clientId: candidate.clientId,
      grantId: candidate.grantId,
      reservationId: candidate.reservationId,
      leaseToken,
      assertLeaseActive: async () => {
        const active = await prisma.backgroundJob.findFirst({
          where: { id: candidate.id, status: "RUNNING", leaseToken },
          select: { id: true },
        });
        if (!active) {
          throw new JobLeaseLostError(candidate.id);
        }
      },
    };

    try {
      await revalidateJobGrant(jobCtx);
      if (!handler) {
        throw new Error(`No job handler registered for ${candidate.jobType}`);
      }
      const result = await handler((candidate.payload as Record<string, unknown>) ?? {}, jobCtx);

      // Lease-fenced completion: only commit if this worker still holds the active leaseToken
      const committed = await prisma.backgroundJob.updateMany({
        where: { id: candidate.id, status: "RUNNING", leaseToken },
        data: {
          status: "COMPLETED",
          leaseToken: null,
          result: (result ?? { ok: true }) as object,
          completedAt: new Date(),
          lastError: null,
        },
      });
      if (committed.count === 0) {
        return prisma.backgroundJob.findUnique({ where: { id: jobId } });
      }
      return prisma.backgroundJob.findUnique({ where: { id: jobId } });
    } catch (err) {
      // If lease was lost to a newer worker, exit cleanly without touching the job or reservation
      if (err instanceof JobLeaseLostError) {
        return prisma.backgroundJob.findUnique({ where: { id: jobId } });
      }
      const message = err instanceof Error ? err.message : "Job execution failed";
      const nonRetryableGrantError =
        /revoked|expired|no longer exists|outside authorizing|Cross-agency/i.test(message);

      if (nonRetryableGrantError || attemptNum >= candidate.maxAttempts) {
        const committed = await prisma.backgroundJob.updateMany({
          where: { id: candidate.id, status: "RUNNING", leaseToken },
          data: {
            status: "DEAD_LETTER",
            leaseToken: null,
            completedAt: new Date(),
            lastError: message.slice(0, 1000),
          },
        });
        if (committed.count > 0 && candidate.reservationId) {
          await QuotaService.releaseReservation(candidate.reservationId);
        }
        return prisma.backgroundJob.findUnique({ where: { id: jobId } });
      }

      const delayMs = baseBackoffMs * Math.pow(2, attemptNum - 1);
      await prisma.backgroundJob.updateMany({
        where: { id: candidate.id, status: "RUNNING", leaseToken },
        data: {
          status: "QUEUED",
          leaseToken: null,
          runAfter: new Date(Date.now() + delayMs),
          lastError: message.slice(0, 1000),
        },
      });
      return prisma.backgroundJob.findUnique({ where: { id: jobId } });
    }
  }

  static async processDueJobs(options?: {
    maxJobs?: number;
    maxConcurrentPerAgency?: number;
    maxConcurrentPerProvider?: number;
    baseBackoffMs?: number;
    handlers?: JobHandlerMap;
  }) {
    await this.reclaimStaleRunningJobs();

    const maxJobs = options?.maxJobs ?? 10;
    const maxPerAgency = options?.maxConcurrentPerAgency ?? 2;
    const maxPerProvider = options?.maxConcurrentPerProvider ?? 3;

    const now = new Date();
    const candidates = await prisma.backgroundJob.findMany({
      where: {
        status: "QUEUED",
        runAfter: { lte: now },
      },
      orderBy: [{ runAfter: "asc" }, { createdAt: "asc" }],
      take: maxJobs * 3,
    });

    const runningJobs = await prisma.backgroundJob.findMany({
      where: { status: "RUNNING" },
      select: { agencyId: true, providerKey: true },
    });

    const agencyRunning = new Map<string, number>();
    const providerRunning = new Map<string, number>();
    for (const r of runningJobs) {
      if (r.agencyId) agencyRunning.set(r.agencyId, (agencyRunning.get(r.agencyId) ?? 0) + 1);
      if (r.providerKey)
        providerRunning.set(r.providerKey, (providerRunning.get(r.providerKey) ?? 0) + 1);
    }

    let processed = 0;
    let completed = 0;
    let retried = 0;
    let deadLettered = 0;

    for (const candidate of candidates) {
      if (processed >= maxJobs) break;

      if (candidate.agencyId && (agencyRunning.get(candidate.agencyId) ?? 0) >= maxPerAgency) {
        continue;
      }
      if (
        candidate.providerKey &&
        (providerRunning.get(candidate.providerKey) ?? 0) >= maxPerProvider
      ) {
        continue;
      }

      if (candidate.agencyId) {
        agencyRunning.set(candidate.agencyId, (agencyRunning.get(candidate.agencyId) ?? 0) + 1);
      }
      if (candidate.providerKey) {
        providerRunning.set(
          candidate.providerKey,
          (providerRunning.get(candidate.providerKey) ?? 0) + 1
        );
      }

      try {
        const updated = await this.processJobById(candidate.id, options);
        if (!updated) continue;
        processed += 1;
        if (updated.status === "COMPLETED") completed += 1;
        else if (updated.status === "DEAD_LETTER") deadLettered += 1;
        else if (updated.status === "QUEUED") retried += 1;
      } finally {
        if (candidate.agencyId) {
          agencyRunning.set(
            candidate.agencyId,
            Math.max(0, (agencyRunning.get(candidate.agencyId) ?? 1) - 1)
          );
        }
        if (candidate.providerKey) {
          providerRunning.set(
            candidate.providerKey,
            Math.max(0, (providerRunning.get(candidate.providerKey) ?? 1) - 1)
          );
        }
      }
    }

    return { processed, completed, retried, deadLettered };
  }

  static async getQueueHealth(agencyId?: string) {
    const where = agencyId ? { agencyId } : {};
    const [counts, oldestQueued] = await Promise.all([
      prisma.backgroundJob.groupBy({
        by: ["status"],
        where,
        _count: { id: true },
      }),
      prisma.backgroundJob.findFirst({
        where: { ...where, status: "QUEUED" },
        orderBy: { createdAt: "asc" },
        select: { id: true, jobType: true, createdAt: true },
      }),
    ]);

    const byStatus: Record<string, number> = {
      QUEUED: 0,
      RUNNING: 0,
      COMPLETED: 0,
      DEAD_LETTER: 0,
    };
    for (const c of counts) {
      byStatus[c.status] = c._count.id;
    }

    return { byStatus, oldestQueued };
  }
}
