-- AlterTable Agency
ALTER TABLE "Agency" ADD COLUMN "brandLogoUrl" TEXT;
ALTER TABLE "Agency" ADD COLUMN "brandColor" TEXT;
ALTER TABLE "Agency" ADD COLUMN "billingStatus" TEXT NOT NULL DEFAULT 'PILOT_MANUAL';
ALTER TABLE "Agency" ADD COLUMN "razorpayCustomerId" TEXT;
ALTER TABLE "Agency" ADD COLUMN "razorpaySubscriptionId" TEXT;
ALTER TABLE "Agency" ADD COLUMN "monthlyCogsAlertInr" DECIMAL;

-- AlterTable Client
ALTER TABLE "Client" ADD COLUMN "reportRecipients" TEXT;
ALTER TABLE "Client" ADD COLUMN "autoSendReports" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable Report
ALTER TABLE "Report" ADD COLUMN "periodKey" TEXT;
ALTER TABLE "Report" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'DRAFT';
ALTER TABLE "Report" ADD COLUMN "approvedById" TEXT;
ALTER TABLE "Report" ADD COLUMN "approvedAt" DATETIME;

-- CreateTable ProviderAuthorization
CREATE TABLE "ProviderAuthorization" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerSubject" TEXT,
    "authorizedByUserId" TEXT NOT NULL,
    "grantedScopes" TEXT,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT,
    "accessTokenExpiresAt" DATETIME,
    "dataAccessExpiresAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "lastValidatedAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProviderAuthorization_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ProviderAuthorization_agencyId_provider_idx" ON "ProviderAuthorization"("agencyId", "provider");

-- CreateTable AdAccountLink
CREATE TABLE "AdAccountLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "authorizationId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalAccountId" TEXT NOT NULL,
    "loginCustomerId" TEXT,
    "accountName" TEXT,
    "currency" TEXT,
    "timezone" TEXT,
    "status" TEXT NOT NULL DEFAULT 'CONNECTED',
    "lastSyncAt" DATETIME,
    "lastSyncStatus" TEXT,
    "lastSyncError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AdAccountLink_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AdAccountLink_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AdAccountLink_authorizationId_fkey" FOREIGN KEY ("authorizationId") REFERENCES "ProviderAuthorization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AdAccountLink_clientId_provider_externalAccountId_key" ON "AdAccountLink"("clientId", "provider", "externalAccountId");
CREATE INDEX "AdAccountLink_agencyId_provider_idx" ON "AdAccountLink"("agencyId", "provider");

-- CreateTable ReportDelivery
CREATE TABLE "ReportDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reportId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sentAt" DATETIME,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ReportDelivery_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ReportDelivery_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ReportDelivery_clientId_periodKey_recipientEmail_key" ON "ReportDelivery"("clientId", "periodKey", "recipientEmail");
CREATE INDEX "ReportDelivery_reportId_idx" ON "ReportDelivery"("reportId");

-- CreateTable UsageEvent
CREATE TABLE "UsageEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT,
    "userId" TEXT,
    "workflowType" TEXT NOT NULL,
    "provider" TEXT,
    "model" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "externalApiCalls" INTEGER NOT NULL DEFAULT 0,
    "creditUnits" INTEGER NOT NULL DEFAULT 0,
    "estimatedCostInr" DECIMAL NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "cacheHit" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UsageEvent_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "UsageEvent_agencyId_createdAt_idx" ON "UsageEvent"("agencyId", "createdAt");
CREATE INDEX "UsageEvent_agencyId_workflowType_createdAt_idx" ON "UsageEvent"("agencyId", "workflowType", "createdAt");

-- CreateTable QuotaOverride
CREATE TABLE "QuotaOverride" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientLimit" INTEGER,
    "userLimit" INTEGER,
    "aiCredits" INTEGER,
    "reportLimit" INTEGER,
    "syncLimit" INTEGER,
    "reason" TEXT,
    "updatedById" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "QuotaOverride_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "QuotaOverride_agencyId_key" ON "QuotaOverride"("agencyId");

-- CreateTable ResponseCache
CREATE TABLE "ResponseCache" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cacheKey" TEXT NOT NULL,
    "workflowType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "hitCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ResponseCache_cacheKey_key" ON "ResponseCache"("cacheKey");
CREATE INDEX "ResponseCache_expiresAt_idx" ON "ResponseCache"("expiresAt");

-- CreateTable BillingInvoice
CREATE TABLE "BillingInvoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "planTier" TEXT NOT NULL,
    "amountInr" DECIMAL NOT NULL,
    "gstAmountInr" DECIMAL NOT NULL DEFAULT 0,
    "totalInr" DECIMAL NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "providerOrderId" TEXT,
    "providerPaymentId" TEXT,
    "issuedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BillingInvoice_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "BillingInvoice_invoiceNumber_key" ON "BillingInvoice"("invoiceNumber");
CREATE INDEX "BillingInvoice_agencyId_issuedAt_idx" ON "BillingInvoice"("agencyId", "issuedAt");
