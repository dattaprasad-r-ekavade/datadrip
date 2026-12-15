interface ReportMetric {
  platform: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
}

interface ReportTemplateInput {
  clientName: string;
  periodStart: Date;
  periodEnd: Date;
  summary: string;
  title?: string;
  metrics: ReportMetric[];
}

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const formatDate = (date: Date) =>
  new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(date);

const formatCurrency = (value: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(value);

export const renderReportHtml = ({
  clientName,
  periodStart,
  periodEnd,
  summary,
  title,
  metrics,
}: ReportTemplateInput) => {
  const safeClientName = escapeHtml(clientName);
  const safeSummary = escapeHtml(summary);
  const safeTitle = escapeHtml(title ?? "Weekly performance report");

  const rows = metrics
    .map(
      (metric) => `
        <tr>
          <td>${escapeHtml(metric.platform)}</td>
          <td>${escapeHtml(formatCurrency(metric.spend))}</td>
          <td>${Number(metric.impressions)}</td>
          <td>${Number(metric.clicks)}</td>
          <td>${Number(metric.conversions)}</td>
        </tr>
      `
    )
    .join("");

  return `
    <html>
      <head>
        <meta charset="utf-8" />
        <style>
          body { font-family: Arial, sans-serif; color: #111827; }
          .container { max-width: 640px; margin: 0 auto; padding: 24px; }
          h1 { font-size: 20px; margin-bottom: 8px; }
          p { font-size: 14px; line-height: 1.6; }
          table { width: 100%; border-collapse: collapse; margin-top: 16px; }
          th, td { text-align: left; padding: 8px; border-bottom: 1px solid #e5e7eb; font-size: 13px; }
          th { background: #f9fafb; }
        </style>
      </head>
      <body>
        <div class="container">
          <h1>${safeTitle}: ${safeClientName}</h1>
          <p>${escapeHtml(formatDate(periodStart))} – ${escapeHtml(formatDate(periodEnd))}</p>
          <p>${safeSummary}</p>
          <table>
            <thead>
              <tr>
                <th>Platform</th>
                <th>Spend</th>
                <th>Impressions</th>
                <th>Clicks</th>
                <th>Conversions</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
          ${
            metrics.length > 1
              ? `<p style="font-size: 12px; color: #6b7280; margin-top: 12px;">Note: Google Ads and Meta Ads conversions are attributed independently by each platform and are not deduplicated across channels.</p>`
              : ""
          }
        </div>
      </body>
    </html>
  `;
};
