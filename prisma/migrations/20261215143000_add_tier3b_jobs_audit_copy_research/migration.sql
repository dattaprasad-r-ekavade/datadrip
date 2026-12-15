-- CreateTable BackgroundJob
CREATE TABLE "BackgroundJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT,
    "clientId" TEXT,
    "jobType" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "providerKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "payload" JSONB NOT NULL,
    "result" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "runAfter" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "BackgroundJob_idempotencyKey_key" ON "BackgroundJob"("idempotencyKey");
CREATE INDEX "BackgroundJob_status_runAfter_idx" ON "BackgroundJob"("status", "runAfter");
CREATE INDEX "BackgroundJob_agencyId_jobType_status_idx" ON "BackgroundJob"("agencyId", "jobType", "status");

-- CreateTable AuditLog
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AuditLog_agencyId_createdAt_idx" ON "AuditLog"("agencyId", "createdAt");
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");

-- CreateTable BrandVoiceProfile
CREATE TABLE "BrandVoiceProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "offer" TEXT NOT NULL,
    "targetAudience" TEXT NOT NULL,
    "tone" TEXT NOT NULL DEFAULT 'Professional & Direct',
    "landingPageUrl" TEXT,
    "prohibitedTerms" TEXT,
    "approvedClaims" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "BrandVoiceProfile_clientId_key" ON "BrandVoiceProfile"("clientId");
CREATE INDEX "BrandVoiceProfile_agencyId_idx" ON "BrandVoiceProfile"("agencyId");

-- CreateTable AdCopyDraft
CREATE TABLE "AdCopyDraft" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "brandVoiceId" TEXT,
    "channel" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'English',
    "brief" TEXT NOT NULL,
    "targetKeywords" TEXT,
    "variants" JSONB NOT NULL,
    "validationWarnings" JSONB,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "reviewedById" TEXT,
    "approvedAt" DATETIME,
    "exportedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AdCopyDraft_brandVoiceId_fkey" FOREIGN KEY ("brandVoiceId") REFERENCES "BrandVoiceProfile" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "AdCopyDraft_agencyId_clientId_createdAt_idx" ON "AdCopyDraft"("agencyId", "clientId", "createdAt");

-- CreateTable ResearchBrief
CREATE TABLE "ResearchBrief" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "findings" JSONB NOT NULL,
    "hypotheses" JSONB,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE INDEX "ResearchBrief_agencyId_clientId_createdAt_idx" ON "ResearchBrief"("agencyId", "clientId", "createdAt");

-- CreateTable ResearchSource
CREATE TABLE "ResearchSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "briefId" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "sourceTitle" TEXT NOT NULL,
    "quotedSnippet" TEXT NOT NULL,
    "retrievedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ResearchSource_briefId_fkey" FOREIGN KEY ("briefId") REFERENCES "ResearchBrief" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ResearchSource_briefId_idx" ON "ResearchSource"("briefId");
