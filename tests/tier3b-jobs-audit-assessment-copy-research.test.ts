import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import test, { after, before } from "node:test";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-tier3b-"));
const dbPath = path.join(tmpDir, "test.db");

process.env.DATABASE_URL = `file:${dbPath.replace(/\\/g, "/")}`;
process.env.NEXTAUTH_SECRET = "test-nextauth-secret-32-chars-minimum";
process.env.TOKEN_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-32-chars-min";
process.env.CRON_SECRET = "super-secret-cron-token-for-tests";
delete process.env.TURSO_DATABASE_URL;

execSync("npx prisma db push --skip-generate --accept-data-loss", {
  cwd: process.cwd(),
  env: { ...process.env },
  stdio: "pipe",
});

let prismaModule: typeof import("@/lib/prisma");
let jobsModule: typeof import("@/lib/services/jobs");
let auditModule: typeof import("@/lib/services/audit");
let assessmentModule: typeof import("@/lib/services/assessment");
let copyModule: typeof import("@/lib/services/copywriting");
let ssrfModule: typeof import("@/lib/security/ssrf");
let researchModule: typeof import("@/lib/services/research");

before(async () => {
  await import("@/lib/env");
  prismaModule = await import("@/lib/prisma");
  jobsModule = await import("@/lib/services/jobs");
  auditModule = await import("@/lib/services/audit");
  assessmentModule = await import("@/lib/services/assessment");
  copyModule = await import("@/lib/services/copywriting");
  ssrfModule = await import("@/lib/security/ssrf");
  researchModule = await import("@/lib/services/research");
});

after(async () => {
  await prismaModule?.prisma.$disconnect();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows handle release
  }
});

test("P3.3.1 JobQueueService enforces idempotency, retries with backoff, and dead-letters exhausted jobs", async () => {
  const first = await jobsModule.JobQueueService.enqueue({
    agencyId: "ag-q1",
    jobType: "AI_ASSESSMENT",
    idempotencyKey: "job-idem-1",
    payload: { clientId: "c1" },
    maxAttempts: 2,
  });
  assert.equal(first.deduplicated, false);

  const dup = await jobsModule.JobQueueService.enqueue({
    agencyId: "ag-q1",
    jobType: "AI_ASSESSMENT",
    idempotencyKey: "job-idem-1",
    payload: { clientId: "c1" },
  });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.job.id, first.job.id);

  // Run attempt 1 -> fails & reschedules with backoff
  const run1 = await jobsModule.JobQueueService.processDueJobs({
    maxJobs: 5,
    baseBackoffMs: 1,
    handlers: {
      AI_ASSESSMENT: async () => {
        throw new Error("Transient upstream timeout");
      },
    },
  });
  assert.equal(run1.retried, 1);

  // Wait 10ms so backoff expires and run attempt 2 -> DEAD_LETTER
  await new Promise((r) => setTimeout(r, 15));
  const run2 = await jobsModule.JobQueueService.processDueJobs({
    maxJobs: 5,
    baseBackoffMs: 1,
    handlers: {
      AI_ASSESSMENT: async () => {
        throw new Error("Persistent failure");
      },
    },
  });
  assert.equal(run2.deadLettered, 1);

  const finalJob = await prismaModule.prisma.backgroundJob.findUnique({
    where: { id: first.job.id },
  });
  assert.equal(finalJob?.status, "DEAD_LETTER");
  assert.equal(finalJob?.attempts, 2);
});

test("P2.3 AuditLog records mutations and DATA_PURGE wipes client ad data cleanly", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Privacy Agency" } });
  const client = await prisma.client.create({ data: { name: "Purge Client", agencyId: agency.id } });
  await prisma.campaignMetric.create({
    data: {
      clientId: client.id,
      platform: "META",
      campaignId: "c-purge",
      date: new Date(Date.now() - 86_400_000),
      spend: 500,
      impressions: 1000,
      clicks: 20,
      conversions: 2,
    },
  });

  await auditModule.AuditLogService.record({
    agencyId: agency.id,
    userId: "u-admin",
    action: "client.data_purged_immediate",
    entityType: "Client",
    entityId: client.id,
  });

  const logs = await auditModule.AuditLogService.listForAgency(agency.id);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].action, "client.data_purged_immediate");

  await jobsModule.JobQueueService.enqueue({
    agencyId: agency.id,
    clientId: client.id,
    jobType: "DATA_PURGE",
    payload: { clientId: client.id },
  });
  await jobsModule.JobQueueService.processDueJobs({ maxJobs: 5 });

  const remainingMetrics = await prisma.campaignMetric.count({ where: { clientId: client.id } });
  assert.equal(remainingMetrics, 0);
});

test("P4.1.1 Grounded campaign assessment refuses empty data and creates auditable review queue entry", async () => {
  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Assessment Agency", aiEnabled: false } });
  const emptyClient = await prisma.client.create({
    data: { name: "Empty Client", agencyId: agency.id },
  });

  await assert.rejects(
    () =>
      assessmentModule.CampaignAssessmentService.runGroundedAssessment({
        clientId: emptyClient.id,
        agencyId: agency.id,
      }),
    /insufficient campaign metrics/i
  );

  const activeClient = await prisma.client.create({
    data: { name: "Active Client", agencyId: agency.id },
  });
  const yesterday = new Date(Date.now() - 86_400_000);
  await prisma.campaignMetric.create({
    data: {
      clientId: activeClient.id,
      platform: "GOOGLE",
      campaignId: "g-zero-conv",
      date: yesterday,
      spend: 4000,
      impressions: 15000,
      clicks: 200,
      conversions: 0,
    },
  });

  const result = await assessmentModule.CampaignAssessmentService.runGroundedAssessment({
    clientId: activeClient.id,
    agencyId: agency.id,
    days: 7,
  });

  assert.equal(result.insight.status, "PENDING");
  assert.ok(result.assessment.evidenceMetrics.length >= 1);
  assert.ok(result.assessment.recommendedActions.length >= 1);
  assert.ok(result.assessment.caveats.length >= 1);

  const reviewed = await assessmentModule.CampaignAssessmentService.reviewAssessment({
    insightId: result.insight.id,
    agencyId: agency.id,
    userId: "manager-1",
    decision: "APPROVED",
    managerNotes: "Testing negative keywords next Monday.",
  });
  assert.equal(reviewed?.status, "IN_PROGRESS");
});

test("P4.4.1 Ad copywriting studio enforces Google RSA / Meta limits, prohibited claims, and CSV export", async () => {
  const badGoogle = copyModule.validateGoogleRsaVariant(
    {
      headlines: ["This headline is definitely way longer than thirty characters"],
      descriptions: ["We offer 100% guaranteed results for your business right now."],
    },
    ["secret-forbidden"]
  );
  assert.equal(badGoogle.valid, false);
  assert.ok(badGoogle.warnings.some((w) => w.includes("exceeds 30 chars")));
  assert.ok(badGoogle.warnings.some((w) => w.includes("prohibited")));

  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Copy Agency" } });
  const client = await prisma.client.create({ data: { name: "EdTech Pune", agencyId: agency.id } });

  await copyModule.CopywritingService.upsertBrandVoice({
    agencyId: agency.id,
    clientId: client.id,
    offer: "Data Science Bootcamp",
    targetAudience: "Working Professionals",
    prohibitedTerms: "100% placement",
  });

  const created = await copyModule.CopywritingService.createDraft({
    agencyId: agency.id,
    clientId: client.id,
    channel: "GOOGLE",
    brief: "Weekend live cohort in Pune with mentor reviews.",
    targetKeywords: "data science course pune, python bootcamp",
  });

  assert.equal(created.validation.valid, true);
  assert.equal(created.draft.status, "DRAFT");

  const approved = await copyModule.CopywritingService.updateDraftStatus({
    draftId: created.draft.id,
    agencyId: agency.id,
    userId: "admin-1",
    status: "APPROVED",
  });
  assert.equal(approved?.status, "APPROVED");

  const csv = copyModule.exportAdCopyDraftCsv(created.draft);
  assert.match(csv, /^Type,Index,Text,CharCount/);
  assert.match(csv, /Headline,1,/);
});

test("P4.2.1 SSRF validator blocks private/loopback/metadata IPs and ResearchService stores verifiable citations", async () => {
  assert.throws(() => ssrfModule.assertSafePublicUrl("http://127.0.0.1/admin"), /Blocked/i);
  assert.throws(() => ssrfModule.assertSafePublicUrl("http://localhost:3000"), /Blocked/i);
  assert.throws(() => ssrfModule.assertSafePublicUrl("http://169.254.169.254/latest/meta-data"), /Blocked/i);
  assert.throws(() => ssrfModule.assertSafePublicUrl("http://10.0.0.5/internal"), /Blocked/i);
  assert.throws(() => ssrfModule.assertSafePublicUrl("file:///etc/passwd"), /Unsupported URL scheme/i);

  const { prisma } = prismaModule;
  const agency = await prisma.agency.create({ data: { name: "Research Agency" } });
  const client = await prisma.client.create({ data: { name: "SaaS Client", agencyId: agency.id } });

  const fakeFetch = (async () =>
    new Response(
      `<html><head><title>Competitor Offer Page</title><meta name="description" content="Free 7-day trial for Pune businesses with GST invoicing."></head><body>Hero copy</body></html>`,
      { status: 200, headers: { "Content-Type": "text/html" } }
    )) as unknown as typeof fetch;

  const { brief } = await researchModule.ResearchService.runSourcedBrief({
    agencyId: agency.id,
    clientId: client.id,
    userId: "admin-1",
    topic: "Competitor landing page offers",
    sourceUrls: ["https://example.com/pricing"],
    fetchFn: fakeFetch,
  });

  assert.equal(brief.sources.length, 1);
  assert.equal(brief.sources[0].sourceUrl, "https://example.com/pricing");
  assert.equal(brief.sources[0].sourceTitle, "Competitor Offer Page");
  assert.match(brief.sources[0].quotedSnippet, /GST invoicing/);
  assert.ok(brief.sources[0].retrievedAt instanceof Date);
});
