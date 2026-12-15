import { prisma } from "@/lib/prisma";
import { renderReportHtml } from "@/lib/reports/template";
import { getCompleteAccountLocalPeriod } from "@/lib/date/periods";
import { sendEmail } from "@/lib/services/email";

export const formatReportPeriodLabel = (days: number): { title: string; periodPhrase: string } => {
  if (days === 7) {
    return { title: "Weekly performance report", periodPhrase: "the last 7 days" };
  }
  if (days === 30) {
    return { title: "Monthly performance report", periodPhrase: "the last 30 days" };
  }
  const unit = days === 1 ? "day" : "days";
  return {
    title: `${days}-day performance report`,
    periodPhrase: `the last ${days} ${unit}`,
  };
};

export const parseRecipientEmails = (raw: string | null | undefined): string[] => {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,;\s]+/)) {
    const email = part.trim().toLowerCase();
    if (email && email.includes("@")) {
      seen.add(email);
    }
  }
  return Array.from(seen);
};

export interface DeliverReportResult {
  reportId: string;
  sent: number;
  skippedAlreadySent: number;
  failed: number;
  failures: Array<{ recipient: string; reason: string }>;
}

export class ReportService {
  static async generateForClient(
    clientId: string,
    days = 7,
    options?: { reuseExistingForPeriod?: boolean }
  ) {
    const normalizedDays = Math.min(90, Math.max(1, Math.floor(days)));

    const client = await prisma.client.findUnique({
      where: { id: clientId },
      include: { agency: true },
    });

    if (!client) {
      throw new Error("Client not found");
    }

    const period = getCompleteAccountLocalPeriod(normalizedDays, client.agency.timezone || "Asia/Kolkata");
    const periodKey = `${period.since}_${period.until}`;

    if (options?.reuseExistingForPeriod) {
      const existing = await prisma.report.findFirst({
        where: { clientId, periodKey },
        orderBy: { createdAt: "desc" },
        include: { client: { select: { id: true, name: true } } },
      });
      if (existing) {
        return existing;
      }
    }

    const metrics = await prisma.campaignMetric.groupBy({
      by: ["platform"],
      where: {
        clientId,
        date: { gte: period.startDate, lte: period.endDate },
      },
      _sum: {
        spend: true,
        impressions: true,
        clicks: true,
        conversions: true,
      },
    });

    const formattedMetrics = metrics.map((row) => ({
      platform: row.platform,
      spend: Number(row._sum.spend ?? 0),
      impressions: Number(row._sum.impressions ?? 0),
      clicks: Number(row._sum.clicks ?? 0),
      conversions: Number(row._sum.conversions ?? 0),
    }));

    const { title, periodPhrase } = formatReportPeriodLabel(normalizedDays);

    const summary =
      formattedMetrics.length === 0
        ? `No campaign data captured for ${periodPhrase}.`
        : `Here is a summary of your ad performance for ${periodPhrase}.`;

    const reportHtml = renderReportHtml({
      clientName: client.name,
      periodStart: period.startDate,
      periodEnd: period.endDate,
      summary,
      title,
      metrics: formattedMetrics,
    });

    return prisma.report.create({
      data: {
        clientId,
        periodStart: period.startDate,
        periodEnd: period.endDate,
        periodKey,
        channelData: formattedMetrics,
        summary,
        reportHtml,
        status: "DRAFT",
      },
      include: {
        client: {
          select: { id: true, name: true },
        },
      },
    });
  }

  static async approveReport(
    reportId: string,
    actor: { userId: string; agencyId: string | null; isSuperAdmin: boolean }
  ) {
    const report = await prisma.report.findUnique({
      where: { id: reportId },
      include: { client: { select: { agencyId: true } } },
    });

    if (!report) {
      return null;
    }

    if (!actor.isSuperAdmin && report.client.agencyId !== actor.agencyId) {
      throw new Error("Forbidden");
    }

    return prisma.report.update({
      where: { id: report.id },
      data: {
        status: report.status === "SENT" ? "SENT" : "APPROVED",
        approvedById: actor.userId,
        approvedAt: new Date(),
      },
      include: {
        client: { select: { id: true, name: true } },
      },
    });
  }

  /**
   * Idempotent delivery keyed by unique (clientId, periodKey, recipientEmail).
   * Calling twice for the same period sends at most 1 email per recipient and updates report.sentAt.
   */
  static async deliverReport(
    reportId: string,
    options?: {
      recipients?: string[];
      allowAutoSendUnapproved?: boolean;
      sendFn?: typeof sendEmail;
    }
  ): Promise<DeliverReportResult> {
    const report = await prisma.report.findUnique({
      where: { id: reportId },
      include: {
        client: {
          include: { agency: true },
        },
      },
    });

    if (!report) {
      throw new Error("Report not found");
    }

    const canSend =
      report.status === "APPROVED" ||
      report.status === "SENT" ||
      (Boolean(options?.allowAutoSendUnapproved) && report.client.autoSendReports);

    if (!canSend) {
      throw new Error("Report must be approved by an account manager before delivery");
    }

    const recipients =
      options?.recipients && options.recipients.length > 0
        ? parseRecipientEmails(options.recipients.join(","))
        : parseRecipientEmails(report.client.reportRecipients);

    if (recipients.length === 0) {
      throw new Error("No client recipients configured for report delivery");
    }

    const periodKey =
      report.periodKey ??
      `${report.periodStart.toISOString().slice(0, 10)}_${report.periodEnd.toISOString().slice(0, 10)}`;

    const mailer = options?.sendFn ?? sendEmail;
    let sent = 0;
    let skippedAlreadySent = 0;
    let failed = 0;
    const failures: Array<{ recipient: string; reason: string }> = [];
    const staleSendingCutoff = new Date(Date.now() - 10 * 60 * 1000);

    for (const recipientEmail of recipients) {
      let deliveryId: string | null = null;

      // Atomic claim: either insert a fresh SENDING row or transition PENDING/FAILED/stale-SENDING -> SENDING
      try {
        const created = await prisma.reportDelivery.create({
          data: {
            reportId: report.id,
            clientId: report.clientId,
            periodKey,
            recipientEmail,
            status: "SENDING",
            attempts: 1,
          },
          select: { id: true },
        });
        deliveryId = created.id;
      } catch (err) {
        const code =
          typeof err === "object" && err !== null && "code" in err
            ? String((err as { code?: unknown }).code)
            : "";
        if (code !== "P2002") {
          throw err;
        }

        const claimed = await prisma.reportDelivery.updateMany({
          where: {
            clientId: report.clientId,
            periodKey,
            recipientEmail,
            OR: [
              { status: { in: ["PENDING", "FAILED"] } },
              { status: "SENDING", updatedAt: { lt: staleSendingCutoff } },
            ],
          },
          data: {
            reportId: report.id,
            status: "SENDING",
            attempts: { increment: 1 },
          },
        });

        if (claimed.count === 0) {
          skippedAlreadySent += 1;
          continue;
        }

        const claimedRow = await prisma.reportDelivery.findUnique({
          where: {
            clientId_periodKey_recipientEmail: {
              clientId: report.clientId,
              periodKey,
              recipientEmail,
            },
          },
          select: { id: true },
        });
        if (!claimedRow) {
          skippedAlreadySent += 1;
          continue;
        }
        deliveryId = claimedRow.id;
      }

      try {
        await mailer({
          to: recipientEmail,
          subject: `${report.client.agency.name} · Performance Report: ${report.client.name}`,
          html: report.reportHtml,
        });

        await prisma.reportDelivery.update({
          where: { id: deliveryId },
          data: {
            status: "SENT",
            sentAt: new Date(),
            error: null,
          },
        });
        sent += 1;
      } catch (err) {
        const reason = err instanceof Error ? err.message : "Email delivery failed";
        await prisma.reportDelivery.update({
          where: { id: deliveryId },
          data: {
            status: "FAILED",
            error: reason.slice(0, 500),
          },
        });
        failed += 1;
        failures.push({ recipient: recipientEmail, reason });
      }
    }

    if (failed === 0 && (sent > 0 || skippedAlreadySent > 0)) {
      await prisma.report.update({
        where: { id: report.id },
        data: {
          status: "SENT",
          sentAt: report.sentAt ?? new Date(),
        },
      });
    }

    return {
      reportId: report.id,
      sent,
      skippedAlreadySent,
      failed,
      failures,
    };
  }

  static async listReportsByAgency(agencyId: string) {
    return prisma.report.findMany({
      where: { client: { agencyId } },
      orderBy: { createdAt: "desc" },
      include: {
        client: {
          select: { id: true, name: true },
        },
        deliveries: {
          select: { id: true, recipientEmail: true, status: true, sentAt: true, error: true },
        },
      },
    });
  }
}
