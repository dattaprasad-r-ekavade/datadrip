import test from "node:test";
import assert from "node:assert/strict";
import {
  buildReconciliationMarkdown,
  parseNativeExportCsv,
  reconcileMetricRows,
  type ReconciliationRow,
} from "../scripts/reconcile-7day-exports";

const make7DayGoogleCsv = (overrides?: {
  omitDay?: string;
  day3SpendDelta?: number;
  includeSummaryRow?: boolean;
}) => {
  const lines = [
    "Campaign performance report",
    "1 December 2026 - 7 December 2026",
    "Day,Campaign ID,Campaign,Cost,Impressions,Clicks,Conversions,Conv. value,Currency",
  ];
  for (let day = 1; day <= 7; day += 1) {
    const date = `2026-12-0${day}`;
    if (overrides?.omitDay === date) continue;
    const spend = day === 3 && overrides?.day3SpendDelta ? 2500 + overrides.day3SpendDelta : 2500;
    lines.push(`${date},1001,Pune Search Leads,₹${spend.toFixed(2)},1200,84,6.50,19500.00,INR`);
    lines.push(`${date},1002,Pune Brand Search,₹500.00,400,60,4.00,12000.00,INR`);
  }
  if (overrides?.includeSummaryRow) {
    lines.push("2026-12-07,,Total: Account,₹21000.00,11200,1008,73.50,220500.00,INR");
  }
  return lines.join("\n");
};

const make7DayMetaCsv = () => {
  const lines = [
    "Reporting starts,Campaign ID,Campaign name,Amount spent (INR),Impressions,Link clicks,Results,Purchase conversion value,Currency",
  ];
  for (let day = 1; day <= 7; day += 1) {
    const date = `0${day}/12/2026`;
    lines.push(`${date},2385001,Meta Lead Form - Pune,1800.50,4500,112,9,0,INR`);
  }
  return lines.join("\n");
};

test("reconcileMetricRows passes on exact 7-day Google Ads export while stripping summary rows", () => {
  const nativeParsed = parseNativeExportCsv({
    csvText: make7DayGoogleCsv({ includeSummaryRow: true }),
    platform: "GOOGLE",
  });
  assert.equal(nativeParsed.errors.length, 0);
  assert.equal(nativeParsed.rows.length, 14);

  const saParsed = parseNativeExportCsv({
    csvText: make7DayGoogleCsv(),
    platform: "GOOGLE",
  });

  const report = reconcileMetricRows(nativeParsed.rows, saParsed.rows, {
    platform: "GOOGLE",
    accountTimezone: "Asia/Kolkata",
    conversionEvent: "Primary Lead",
    attributionWindow: "30-day click",
  });

  assert.equal(report.passed, true);
  assert.equal(report.dateWindow.maxConsecutiveDays, 7);
  assert.equal(report.dateWindow.meetsMinimumDays, true);
  assert.equal(report.totals.native.spend, 21000);
  assert.equal(report.totals.diff.spendDelta, 0);
  assert.equal(report.totals.diff.impressionsDelta, 0);
  assert.equal(report.totals.diff.clicksDelta, 0);
  assert.equal(report.totals.diff.conversionsDelta, 0);
  assert.equal(report.campaignVariances.length, 0);

  const md = buildReconciliationMarkdown(report);
  assert.match(md, /PASS \(100% Match\)/);
  assert.match(md, /Asia\/Kolkata/);
});

test("reconcileMetricRows passes on 7-day Meta Ads Manager DD/MM/YYYY export", () => {
  const nativeParsed = parseNativeExportCsv({
    csvText: make7DayMetaCsv(),
    platform: "META",
  });
  assert.equal(nativeParsed.rows.length, 7);

  const report = reconcileMetricRows(nativeParsed.rows, nativeParsed.rows, {
    platform: "META",
    accountTimezone: "Asia/Kolkata",
    conversionEvent: "lead",
    attributionWindow: "7-day click, 1-day view",
  });

  assert.equal(report.passed, true);
  assert.equal(report.totals.native.spend, 12603.5);
  assert.equal(report.totals.native.conversions, 63);
});

test("reconcileMetricRows fails when window has fewer than 7 consecutive days or a date gap", () => {
  const gapped = parseNativeExportCsv({
    csvText: make7DayGoogleCsv({ omitDay: "2026-12-04" }),
    platform: "GOOGLE",
  });

  const report = reconcileMetricRows(gapped.rows, gapped.rows, {
    platform: "GOOGLE",
  });

  assert.equal(report.passed, false);
  assert.equal(report.dateWindow.meetsMinimumDays, false);
  assert.deepEqual(report.dateWindow.missingDatesInSpan, ["2026-12-04"]);
  assert.ok(report.blockingIssues.some((issue) => issue.includes("Minimum consecutive days")));
});

test("reconcileMetricRows flags spend/clicks/currency variances and netted-out campaign swaps", () => {
  const nativeParsed = parseNativeExportCsv({
    csvText: make7DayGoogleCsv(),
    platform: "GOOGLE",
  });
  const mutatedSa = parseNativeExportCsv({
    csvText: make7DayGoogleCsv({ day3SpendDelta: 12.5 }),
    platform: "GOOGLE",
  });

  const spendReport = reconcileMetricRows(nativeParsed.rows, mutatedSa.rows, {
    platform: "GOOGLE",
  });
  assert.equal(spendReport.passed, false);
  assert.equal(spendReport.totals.diff.spendDelta, 12.5);
  assert.equal(spendReport.campaignVariances.length, 1);
  assert.equal(spendReport.campaignVariances[0].date, "2026-12-03");

  // Netted-out campaign swap on day 1 (totals match, campaign rows disagree) + currency mismatch
  const swappedSa: ReconciliationRow[] = nativeParsed.rows.map((r) => {
    if (r.date === "2026-12-01" && r.campaignId === "1001") {
      return { ...r, clicks: r.clicks + 5, currency: "USD" };
    }
    if (r.date === "2026-12-01" && r.campaignId === "1002") {
      return { ...r, clicks: r.clicks - 5 };
    }
    return r;
  });

  const swapReport = reconcileMetricRows(nativeParsed.rows, swappedSa, {
    platform: "GOOGLE",
  });
  assert.equal(swapReport.passed, false);
  assert.equal(swapReport.currencies.matched, false);
  assert.equal(swapReport.campaignVariances.length, 2);
});
