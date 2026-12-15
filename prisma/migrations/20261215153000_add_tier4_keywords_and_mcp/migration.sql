-- AlterTable
ALTER TABLE "BackgroundJob" ADD COLUMN "grantId" TEXT;
ALTER TABLE "BackgroundJob" ADD COLUMN "leaseToken" TEXT;
ALTER TABLE "BackgroundJob" ADD COLUMN "reservationId" TEXT;

-- AlterTable
ALTER TABLE "ResponseCache" ADD COLUMN "agencyId" TEXT;
ALTER TABLE "ResponseCache" ADD COLUMN "clientId" TEXT;
ALTER TABLE "ResponseCache" ADD COLUMN "fingerprint" TEXT;

-- CreateTable
CREATE TABLE "KeywordImportBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "adAccountLinkId" TEXT,
    "sourceType" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'English',
    "geography" TEXT NOT NULL DEFAULT 'India',
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "dateStart" DATETIME,
    "dateEnd" DATETIME,
    "sourceFingerprint" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "retrievedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "KeywordCluster" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "batchId" TEXT,
    "name" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'English',
    "geography" TEXT NOT NULL DEFAULT 'India',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "KeywordCluster_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "KeywordImportBatch" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "KeywordIdea" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clusterId" TEXT NOT NULL,
    "batchId" TEXT,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "campaignName" TEXT,
    "adGroupName" TEXT,
    "keyword" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "matchTypeSuggestion" TEXT NOT NULL DEFAULT 'PHRASE',
    "metricsSource" TEXT NOT NULL,
    "impressions" INTEGER,
    "clicks" INTEGER,
    "spendMicros" BIGINT,
    "conversions" DECIMAL,
    "avgMonthlySearches" INTEGER,
    "competitionIndex" INTEGER,
    "lowTopOfPageBidMicros" BIGINT,
    "highTopOfPageBidMicros" BIGINT,
    "isNegativeCandidate" BOOLEAN NOT NULL DEFAULT false,
    "negativeReason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "KeywordIdea_clusterId_fkey" FOREIGN KEY ("clusterId") REFERENCES "KeywordCluster" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "KeywordIdea_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "KeywordImportBatch" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "McpApiToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "clientScopeMode" TEXT NOT NULL DEFAULT 'RESTRICTED',
    "allowedClientIds" JSONB NOT NULL,
    "allowedTools" JSONB NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "lastUsedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "McpOAuthCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "codeHash" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientIdParam" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "clientScopeMode" TEXT NOT NULL DEFAULT 'RESTRICTED',
    "allowedClientIds" JSONB NOT NULL,
    "allowedTools" JSONB NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "McpConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "serverUrl" TEXT NOT NULL,
    "serverOrigin" TEXT NOT NULL,
    "transportType" TEXT NOT NULL DEFAULT 'STREAMABLE_HTTP',
    "encryptedAuthConfig" TEXT,
    "allowedTools" JSONB NOT NULL,
    "toolClassifications" JSONB,
    "allowWriteTools" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "lastCheckedAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "McpClientBinding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "approvedResourceId" TEXT,
    "enabledTools" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpClientBinding_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "McpConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProviderRateSlot" (
    "slotKey" TEXT NOT NULL PRIMARY KEY,
    "nextAvailableAt" DATETIME NOT NULL,
    "dailyCount" INTEGER NOT NULL DEFAULT 0,
    "dailyWindowDate" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- AlterTable
ALTER TABLE "UsageEvent" ADD COLUMN "operationId" TEXT;
ALTER TABLE "UsageEvent" ADD COLUMN "reservationStatus" TEXT NOT NULL DEFAULT 'FINALIZED';
CREATE UNIQUE INDEX "UsageEvent_operationId_key" ON "UsageEvent"("operationId");

-- CreateIndex
CREATE INDEX "KeywordImportBatch_agencyId_clientId_createdAt_idx" ON "KeywordImportBatch"("agencyId", "clientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "KeywordImportBatch_agencyId_clientId_sourceFingerprint_key" ON "KeywordImportBatch"("agencyId", "clientId", "sourceFingerprint");

-- CreateIndex
CREATE INDEX "KeywordCluster_agencyId_clientId_createdAt_idx" ON "KeywordCluster"("agencyId", "clientId", "createdAt");

-- CreateIndex
CREATE INDEX "KeywordIdea_clusterId_status_idx" ON "KeywordIdea"("clusterId", "status");

-- CreateIndex
CREATE INDEX "KeywordIdea_agencyId_clientId_status_idx" ON "KeywordIdea"("agencyId", "clientId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "McpApiToken_tokenHash_key" ON "McpApiToken"("tokenHash");

-- CreateIndex
CREATE INDEX "McpApiToken_agencyId_revokedAt_expiresAt_idx" ON "McpApiToken"("agencyId", "revokedAt", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "McpOAuthCode_codeHash_key" ON "McpOAuthCode"("codeHash");

-- CreateIndex
CREATE INDEX "McpOAuthCode_expiresAt_idx" ON "McpOAuthCode"("expiresAt");

-- CreateIndex
CREATE INDEX "McpConnection_agencyId_status_idx" ON "McpConnection"("agencyId", "status");

-- CreateIndex
CREATE INDEX "McpClientBinding_agencyId_clientId_idx" ON "McpClientBinding"("agencyId", "clientId");

-- CreateIndex
CREATE UNIQUE INDEX "McpClientBinding_connectionId_clientId_key" ON "McpClientBinding"("connectionId", "clientId");

-- CreateIndex
CREATE INDEX "ResponseCache_agencyId_clientId_expiresAt_idx" ON "ResponseCache"("agencyId", "clientId", "expiresAt");
