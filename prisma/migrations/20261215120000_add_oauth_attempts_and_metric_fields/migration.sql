-- AlterTable
ALTER TABLE "MetaAccount" ADD COLUMN "conversionActionTypes" TEXT;

-- AlterTable
ALTER TABLE "CampaignMetric" ADD COLUMN "campaignName" TEXT;
ALTER TABLE "CampaignMetric" ADD COLUMN "conversionValue" DECIMAL;
ALTER TABLE "CampaignMetric" ADD COLUMN "currency" TEXT;

-- CreateTable
CREATE TABLE "OAuthAttempt" (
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

-- CreateIndex
CREATE UNIQUE INDEX "OAuthAttempt_nonce_key" ON "OAuthAttempt"("nonce");

-- CreateIndex
CREATE INDEX "OAuthAttempt_agencyId_provider_idx" ON "OAuthAttempt"("agencyId", "provider");

-- CreateIndex
CREATE INDEX "OAuthAttempt_expiresAt_idx" ON "OAuthAttempt"("expiresAt");
