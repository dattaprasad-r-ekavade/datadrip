-- AlterTable
ALTER TABLE "MetaAccount" ADD COLUMN "timezone" TEXT;
ALTER TABLE "MetaAccount" ADD COLUMN "lastSyncAt" DATETIME;
ALTER TABLE "MetaAccount" ADD COLUMN "lastSyncStatus" TEXT;
ALTER TABLE "MetaAccount" ADD COLUMN "lastSyncError" TEXT;

-- AlterTable
ALTER TABLE "GoogleAccount" ADD COLUMN "timezone" TEXT;
ALTER TABLE "GoogleAccount" ADD COLUMN "lastSyncAt" DATETIME;
ALTER TABLE "GoogleAccount" ADD COLUMN "lastSyncStatus" TEXT;
ALTER TABLE "GoogleAccount" ADD COLUMN "lastSyncError" TEXT;

-- AlterTable (nullable first for SQLite compatibility on populated tables, then backfilled)
ALTER TABLE "CampaignMetric" ADD COLUMN "sourceType" TEXT NOT NULL DEFAULT 'API_SYNC';
ALTER TABLE "CampaignMetric" ADD COLUMN "syncedAt" DATETIME;
UPDATE "CampaignMetric" SET "syncedAt" = "createdAt" WHERE "syncedAt" IS NULL;

-- CreateTable
CREATE TABLE "ContactInquiry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "agencyName" TEXT,
    "clientCount" INTEGER,
    "message" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
