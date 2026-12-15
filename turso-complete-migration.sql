-- Complete idempotent Turso/libSQL schema generated from prisma/schema.prisma
-- Regenerate with: npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script --output turso-complete-migration.sql

-- CreateTable
CREATE TABLE IF NOT EXISTS "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "image" TEXT,
    "hashedPassword" TEXT,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "isSuperAdmin" BOOLEAN NOT NULL DEFAULT false,
    "agencyId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "User_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Agency" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "plan" TEXT NOT NULL DEFAULT 'STARTER',
    "aiEnabled" BOOLEAN NOT NULL DEFAULT true,
    "brandLogoUrl" TEXT,
    "brandColor" TEXT,
    "billingStatus" TEXT NOT NULL DEFAULT 'PILOT_MANUAL',
    "razorpayCustomerId" TEXT,
    "razorpaySubscriptionId" TEXT,
    "monthlyCogsAlertInr" DECIMAL,
    "settings" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Client" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reportRecipients" TEXT,
    "autoSendReports" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Client_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "MetaAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT,
    "tokenExpiry" DATETIME NOT NULL,
    "conversionActionTypes" TEXT,
    "timezone" TEXT,
    "lastSyncAt" DATETIME,
    "lastSyncStatus" TEXT,
    "lastSyncError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MetaAccount_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "GoogleAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT NOT NULL,
    "tokenExpiry" DATETIME NOT NULL,
    "timezone" TEXT,
    "lastSyncAt" DATETIME,
    "lastSyncStatus" TEXT,
    "lastSyncError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "GoogleAccount_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CampaignMetric" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "campaignName" TEXT,
    "date" DATETIME NOT NULL,
    "spend" DECIMAL NOT NULL,
    "impressions" INTEGER NOT NULL,
    "clicks" INTEGER NOT NULL,
    "conversions" DECIMAL NOT NULL,
    "conversionValue" DECIMAL,
    "currency" TEXT,
    "sourceType" TEXT NOT NULL DEFAULT 'API_SYNC',
    "syncedAt" DATETIME DEFAULT CURRENT_TIMESTAMP,
    "roas" DECIMAL,
    "cpa" DECIMAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CampaignMetric_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Report" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "periodStart" DATETIME NOT NULL,
    "periodEnd" DATETIME NOT NULL,
    "periodKey" TEXT,
    "channelData" JSONB NOT NULL,
    "summary" TEXT NOT NULL,
    "reportHtml" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "approvedById" TEXT,
    "approvedAt" DATETIME,
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Report_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Insight" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "impactScore" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "aiProvider" TEXT,
    "aiModel" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" DATETIME,
    CONSTRAINT "Insight_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AIProvider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "apiKey" TEXT NOT NULL,
    "model" TEXT,
    "projectId" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PricingPlan" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tier" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "priceMonthly" DECIMAL NOT NULL,
    "priceYearly" DECIMAL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "billingInterval" TEXT NOT NULL DEFAULT 'monthly',
    "clientLimit" INTEGER,
    "userLimit" INTEGER,
    "aiCredits" INTEGER,
    "features" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SystemConfig" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "description" TEXT,
    "updatedById" TEXT,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SystemConfig_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Invitation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "agencyId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "acceptedAt" DATETIME,
    "invitedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Invitation_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Invitation_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Account" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,
    "oauth_token_secret" TEXT,
    "oauth_token" TEXT,
    CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" DATETIME NOT NULL,
    CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "OAuthAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "nonce" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "initiatingUserId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "sessionBinding" TEXT NOT NULL,
    "returnTo" TEXT NOT NULL DEFAULT '/dashboard/clients',
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ContactInquiry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "agencyName" TEXT,
    "clientCount" INTEGER,
    "message" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ProviderAuthorization" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdAccountLink" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "ReportDelivery" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "UsageEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT,
    "userId" TEXT,
    "workflowType" TEXT NOT NULL,
    "operationId" TEXT,
    "reservationStatus" TEXT NOT NULL DEFAULT 'FINALIZED',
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "QuotaOverride" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "ResponseCache" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cacheKey" TEXT NOT NULL,
    "agencyId" TEXT,
    "clientId" TEXT,
    "workflowType" TEXT NOT NULL,
    "fingerprint" TEXT,
    "payload" JSONB NOT NULL,
    "hitCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "BillingInvoice" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "BackgroundJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agencyId" TEXT,
    "clientId" TEXT,
    "jobType" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "providerKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "leaseToken" TEXT,
    "grantId" TEXT,
    "reservationId" TEXT,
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "AuditLog" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "BrandVoiceProfile" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdCopyDraft" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "ResearchBrief" (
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

-- CreateTable
CREATE TABLE IF NOT EXISTS "ResearchSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "briefId" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "sourceTitle" TEXT NOT NULL,
    "quotedSnippet" TEXT NOT NULL,
    "retrievedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ResearchSource_briefId_fkey" FOREIGN KEY ("briefId") REFERENCES "ResearchBrief" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "KeywordImportBatch" (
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
CREATE TABLE IF NOT EXISTS "KeywordCluster" (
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
CREATE TABLE IF NOT EXISTS "KeywordIdea" (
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
CREATE TABLE IF NOT EXISTS "McpApiToken" (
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
CREATE TABLE IF NOT EXISTS "McpOAuthCode" (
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
CREATE TABLE IF NOT EXISTS "McpConnection" (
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
CREATE TABLE IF NOT EXISTS "McpClientBinding" (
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
CREATE TABLE IF NOT EXISTS "ProviderRateSlot" (
    "slotKey" TEXT NOT NULL PRIMARY KEY,
    "nextAvailableAt" DATETIME NOT NULL,
    "dailyCount" INTEGER NOT NULL DEFAULT 0,
    "dailyWindowDate" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "MetaAccount_clientId_key" ON "MetaAccount"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "GoogleAccount_clientId_key" ON "GoogleAccount"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CampaignMetric_clientId_platform_campaignId_date_key" ON "CampaignMetric"("clientId", "platform", "campaignId", "date");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PricingPlan_tier_key" ON "PricingPlan"("tier");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SystemConfig_key_key" ON "SystemConfig"("key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Invitation_token_key" ON "Invitation"("token");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Invitation_agencyId_idx" ON "Invitation"("agencyId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "VerificationToken_token_key" ON "VerificationToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "VerificationToken_identifier_token_key" ON "VerificationToken"("identifier", "token");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "OAuthAttempt_nonce_key" ON "OAuthAttempt"("nonce");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OAuthAttempt_agencyId_provider_idx" ON "OAuthAttempt"("agencyId", "provider");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OAuthAttempt_expiresAt_idx" ON "OAuthAttempt"("expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ProviderAuthorization_agencyId_provider_idx" ON "ProviderAuthorization"("agencyId", "provider");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AdAccountLink_agencyId_provider_idx" ON "AdAccountLink"("agencyId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AdAccountLink_clientId_provider_externalAccountId_key" ON "AdAccountLink"("clientId", "provider", "externalAccountId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ReportDelivery_reportId_idx" ON "ReportDelivery"("reportId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ReportDelivery_clientId_periodKey_recipientEmail_key" ON "ReportDelivery"("clientId", "periodKey", "recipientEmail");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UsageEvent_operationId_key" ON "UsageEvent"("operationId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UsageEvent_agencyId_createdAt_idx" ON "UsageEvent"("agencyId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UsageEvent_agencyId_workflowType_createdAt_idx" ON "UsageEvent"("agencyId", "workflowType", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "QuotaOverride_agencyId_key" ON "QuotaOverride"("agencyId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ResponseCache_cacheKey_key" ON "ResponseCache"("cacheKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ResponseCache_expiresAt_idx" ON "ResponseCache"("expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ResponseCache_agencyId_clientId_expiresAt_idx" ON "ResponseCache"("agencyId", "clientId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "BillingInvoice_invoiceNumber_key" ON "BillingInvoice"("invoiceNumber");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BillingInvoice_agencyId_issuedAt_idx" ON "BillingInvoice"("agencyId", "issuedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "BackgroundJob_idempotencyKey_key" ON "BackgroundJob"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BackgroundJob_status_runAfter_idx" ON "BackgroundJob"("status", "runAfter");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BackgroundJob_agencyId_jobType_status_idx" ON "BackgroundJob"("agencyId", "jobType", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AuditLog_agencyId_createdAt_idx" ON "AuditLog"("agencyId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "BrandVoiceProfile_clientId_key" ON "BrandVoiceProfile"("clientId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BrandVoiceProfile_agencyId_idx" ON "BrandVoiceProfile"("agencyId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AdCopyDraft_agencyId_clientId_createdAt_idx" ON "AdCopyDraft"("agencyId", "clientId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ResearchBrief_agencyId_clientId_createdAt_idx" ON "ResearchBrief"("agencyId", "clientId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ResearchSource_briefId_idx" ON "ResearchSource"("briefId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "KeywordImportBatch_agencyId_clientId_createdAt_idx" ON "KeywordImportBatch"("agencyId", "clientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "KeywordImportBatch_agencyId_clientId_sourceFingerprint_key" ON "KeywordImportBatch"("agencyId", "clientId", "sourceFingerprint");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "KeywordCluster_agencyId_clientId_createdAt_idx" ON "KeywordCluster"("agencyId", "clientId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "KeywordIdea_clusterId_status_idx" ON "KeywordIdea"("clusterId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "KeywordIdea_agencyId_clientId_status_idx" ON "KeywordIdea"("agencyId", "clientId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "McpApiToken_tokenHash_key" ON "McpApiToken"("tokenHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "McpApiToken_agencyId_revokedAt_expiresAt_idx" ON "McpApiToken"("agencyId", "revokedAt", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "McpOAuthCode_codeHash_key" ON "McpOAuthCode"("codeHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "McpOAuthCode_expiresAt_idx" ON "McpOAuthCode"("expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "McpConnection_agencyId_status_idx" ON "McpConnection"("agencyId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "McpClientBinding_agencyId_clientId_idx" ON "McpClientBinding"("agencyId", "clientId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "McpClientBinding_connectionId_clientId_key" ON "McpClientBinding"("connectionId", "clientId");
