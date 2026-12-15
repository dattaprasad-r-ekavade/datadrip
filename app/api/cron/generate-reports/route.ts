import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron-auth";
import { prisma } from "@/lib/prisma";
import { ReportService } from "@/lib/services/report";

const STALE_SYNC_THRESHOLD_MS = 36 * 60 * 60 * 1000;
const FAILED_LINK_STATUSES = new Set(["FAILED", "ACCESS_DENIED", "RECONNECT_REQUIRED"]);

export async function POST(request: NextRequest) {
  const authResult = verifyCronAuthorization(request);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const clients = await prisma.client.findMany({
    select: {
      id: true,
      name: true,
      reportRecipients: true,
      autoSendReports: true,
      metaAccount: { select: { lastSyncAt: true, lastSyncStatus: true } },
      googleAccount: { select: { lastSyncAt: true, lastSyncStatus: true } },
      adAccountLinks: {
        select: { status: true, lastSyncAt: true, lastSyncStatus: true },
      },
    },
  });

  let drafted = 0;
  let emailed = 0;
  let skippedAlreadySent = 0;
  let awaitingApproval = 0;
  let skippedStaleOrFailed = 0;
  let failed = 0;
  const failures: Array<{ clientId: string; reason: string }> = [];
  const nowMs = Date.now();

  for (const client of clients) {
    try {
      const report = await ReportService.generateForClient(client.id, 7, {
        reuseExistingForPeriod: true,
      });
      drafted += 1;

      if (!client.autoSendReports || !client.reportRecipients) {
        awaitingApproval += 1;
        continue;
      }

      // Check freshness across legacy accounts and AdAccountLink sources before auto-sending
      const sources: Array<{ status?: string | null; lastSyncAt: Date | null; lastSyncStatus: string | null }> = [
        ...(client.metaAccount ? [client.metaAccount] : []),
        ...(client.googleAccount ? [client.googleAccount] : []),
        ...client.adAccountLinks,
      ];

      const hasFailedSource = sources.some(
        (s) =>
          s.lastSyncStatus === "FAILED" ||
          (s.status ? FAILED_LINK_STATUSES.has(s.status) : false)
      );
      const hasStaleSource = sources.some(
        (s) => !s.lastSyncAt || nowMs - s.lastSyncAt.getTime() > STALE_SYNC_THRESHOLD_MS
      );

      if (sources.length > 0 && (hasFailedSource || hasStaleSource)) {
        skippedStaleOrFailed += 1;
        awaitingApproval += 1;
        failures.push({
          clientId: client.id,
          reason: hasFailedSource
            ? "Auto-send held: connected ad account sync failed; manual review required"
            : "Auto-send held: connected ad account data is stale (>36h); manual review required",
        });
        continue;
      }

      const delivery = await ReportService.deliverReport(report.id, {
        allowAutoSendUnapproved: true,
      });

      emailed += delivery.sent;
      skippedAlreadySent += delivery.skippedAlreadySent;
      failed += delivery.failed;
      for (const f of delivery.failures) {
        failures.push({ clientId: client.id, reason: `${f.recipient}: ${f.reason}` });
      }
    } catch (error) {
      failed += 1;
      failures.push({
        clientId: client.id,
        reason: error instanceof Error ? error.message : "report pipeline failed",
      });
      console.error("Scheduled report pipeline failed:", error);
    }
  }

  return NextResponse.json({
    drafted,
    emailed,
    skippedAlreadySent,
    awaitingApproval,
    skippedStaleOrFailed,
    failed,
    failures,
  });
}
