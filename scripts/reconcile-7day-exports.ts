import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Platform } from "@prisma/client";
import { parseCampaignCsv, type ImportColumnMap } from "@/lib/services/import-metrics";

export interface ReconciliationRow {
  date: string; // YYYY-MM-DD (account-local date)
  campaignId?: string;
  campaignName: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number | null;
  currency: string;
}

export interface ReconciliationTolerances {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number;
  minConsecutiveDays: number;
}

export interface ReconciliationContext {
  platform: Platform;
  accountTimezone?: string;
  conversionEvent?: string;
  attributionWindow?: string;
  tolerances?: Partial<ReconciliationTolerances>;
}

export interface MetricAggregate {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number;
  hasConversionValue: boolean;
}

export interface MetricDiff {
  spendDelta: number;
  impressionsDelta: number;
  clicksDelta: number;
  conversionsDelta: number;
  conversionValueDelta: number | null;
}

export interface DailyReconciliationRow {
  date: string;
  native: MetricAggregate;
  superadverts: MetricAggregate;
  diff: MetricDiff;
  passed: boolean;
  issues: string[];
}

export interface CampaignVarianceRow {
  date: string;
  campaignKey: string;
  campaignName: string;
  native: MetricAggregate;
  superadverts: MetricAggregate;
  diff: MetricDiff;
  issues: string[];
}

export interface ReconciliationReport {
  passed: boolean;
  platform: Platform;
  accountTimezone: string;
  conversionEvent: string;
  attributionWindow: string;
  currencies: {
    native: string[];
    superadverts: string[];
    matched: boolean;
  };
  dateWindow: {
    since: string | null;
    until: string | null;
    distinctDays: number;
    maxConsecutiveDays: number;
    missingDatesInSpan: string[];
    meetsMinimumDays: boolean;
  };
  totals: {
    native: MetricAggregate;
    superadverts: MetricAggregate;
    diff: MetricDiff;
  };
  daily: DailyReconciliationRow[];
  campaignVariances: CampaignVarianceRow[];
  blockingIssues: string[];
  notes: string[];
}

const DEFAULT_TOLERANCES: ReconciliationTolerances = {
  spend: 0.01,
  impressions: 0,
  clicks: 0,
  conversions: 0.01,
  conversionValue: 0.01,
  minConsecutiveDays: 7,
};

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

const emptyAggregate = (): MetricAggregate => ({
  spend: 0,
  impressions: 0,
  clicks: 0,
  conversions: 0,
  conversionValue: 0,
  hasConversionValue: false,
});

const addToAggregate = (agg: MetricAggregate, row: ReconciliationRow): void => {
  agg.spend = round2(agg.spend + row.spend);
  agg.impressions += Math.round(row.impressions);
  agg.clicks += Math.round(row.clicks);
  agg.conversions = round2(agg.conversions + row.conversions);
  if (row.conversionValue !== null && Number.isFinite(row.conversionValue)) {
    agg.conversionValue = round2(agg.conversionValue + row.conversionValue);
    agg.hasConversionValue = true;
  }
};

const computeDiff = (nativeAgg: MetricAggregate, saAgg: MetricAggregate): MetricDiff => ({
  spendDelta: round2(saAgg.spend - nativeAgg.spend),
  impressionsDelta: saAgg.impressions - nativeAgg.impressions,
  clicksDelta: saAgg.clicks - nativeAgg.clicks,
  conversionsDelta: round2(saAgg.conversions - nativeAgg.conversions),
  conversionValueDelta:
    nativeAgg.hasConversionValue || saAgg.hasConversionValue
      ? round2(saAgg.conversionValue - nativeAgg.conversionValue)
      : null,
});

const checkDiffIssues = (diff: MetricDiff, tol: ReconciliationTolerances): string[] => {
  const issues: string[] = [];
  if (Math.abs(diff.spendDelta) > tol.spend + 1e-9) {
    issues.push(`Spend variance ${diff.spendDelta >= 0 ? "+" : ""}${diff.spendDelta.toFixed(2)}`);
  }
  if (Math.abs(diff.impressionsDelta) > tol.impressions) {
    issues.push(
      `Impressions variance ${diff.impressionsDelta >= 0 ? "+" : ""}${diff.impressionsDelta}`
    );
  }
  if (Math.abs(diff.clicksDelta) > tol.clicks) {
    issues.push(`Clicks variance ${diff.clicksDelta >= 0 ? "+" : ""}${diff.clicksDelta}`);
  }
  if (Math.abs(diff.conversionsDelta) > tol.conversions + 1e-9) {
    issues.push(
      `Conversions variance ${diff.conversionsDelta >= 0 ? "+" : ""}${diff.conversionsDelta.toFixed(2)}`
    );
  }
  if (
    diff.conversionValueDelta !== null &&
    Math.abs(diff.conversionValueDelta) > tol.conversionValue + 1e-9
  ) {
    issues.push(
      `Conversion value variance ${diff.conversionValueDelta >= 0 ? "+" : ""}${diff.conversionValueDelta.toFixed(2)}`
    );
  }
  return issues;
};

const isSummaryCampaignName = (name: string): boolean => {
  const trimmed = name.trim().toLowerCase();
  return (
    trimmed === "total" ||
    trimmed === "all campaigns" ||
    trimmed === "account total" ||
    trimmed.startsWith("total:") ||
    trimmed.startsWith("total -") ||
    trimmed.startsWith("total (")
  );
};

export function parseNativeExportCsv(input: {
  csvText: string;
  platform: Platform;
  defaultCurrency?: string;
  columnMap?: ImportColumnMap;
}): { rows: ReconciliationRow[]; skipped: number; errors: string[] } {
  const parsed = parseCampaignCsv(input);
  const rows: ReconciliationRow[] = [];
  let summarySkipped = 0;

  for (const r of parsed.rows) {
    if (isSummaryCampaignName(r.campaignName)) {
      summarySkipped += 1;
      continue;
    }
    rows.push({
      date: r.date.toISOString().slice(0, 10),
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      spend: round2(r.spend),
      impressions: Math.round(r.impressions),
      clicks: Math.round(r.clicks),
      conversions: round2(r.conversions),
      conversionValue: r.conversionValue !== null ? round2(r.conversionValue) : null,
      currency: r.currency.toUpperCase(),
    });
  }

  return {
    rows,
    skipped: parsed.skipped + summarySkipped,
    errors: parsed.errors,
  };
}

const addOneUtcDay = (ymd: string): string => {
  const dt = new Date(`${ymd}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
};

const analyzeDateSpan = (dates: string[], minConsecutiveDays: number) => {
  const sorted = Array.from(new Set(dates)).sort();
  if (sorted.length === 0) {
    return {
      since: null,
      until: null,
      distinctDays: 0,
      maxConsecutiveDays: 0,
      missingDatesInSpan: [] as string[],
      meetsMinimumDays: false,
    };
  }

  const since = sorted[0];
  const until = sorted[sorted.length - 1];
  const present = new Set(sorted);
  const missingDatesInSpan: string[] = [];

  let cursor = since;
  let currentStreak = 0;
  let maxConsecutiveDays = 0;

  while (cursor <= until) {
    if (present.has(cursor)) {
      currentStreak += 1;
      if (currentStreak > maxConsecutiveDays) {
        maxConsecutiveDays = currentStreak;
      }
    } else {
      missingDatesInSpan.push(cursor);
      currentStreak = 0;
    }
    cursor = addOneUtcDay(cursor);
  }

  return {
    since,
    until,
    distinctDays: sorted.length,
    maxConsecutiveDays,
    missingDatesInSpan,
    meetsMinimumDays: maxConsecutiveDays >= minConsecutiveDays,
  };
};

const normalizeCampaignKey = (row: ReconciliationRow): string => {
  const id = row.campaignId?.trim();
  if (id && !id.startsWith("csv_")) {
    return `id:${id.toLowerCase()}`;
  }
  return `name:${row.campaignName.trim().toLowerCase()}`;
};

export function reconcileMetricRows(
  nativeRows: ReconciliationRow[],
  superadvertsRows: ReconciliationRow[],
  context: ReconciliationContext
): ReconciliationReport {
  const tol: ReconciliationTolerances = {
    ...DEFAULT_TOLERANCES,
    ...context.tolerances,
  };

  const blockingIssues: string[] = [];
  const notes: string[] = [
    "Platform attribution delay caveat: Google Ads and Meta conversions can shift retroactively during the 7-30 day attribution window; reconcile complete past days after stabilization.",
  ];

  const nativeCurrencies = Array.from(
    new Set(nativeRows.map((r) => r.currency.toUpperCase()).filter(Boolean))
  ).sort();
  const saCurrencies = Array.from(
    new Set(superadvertsRows.map((r) => r.currency.toUpperCase()).filter(Boolean))
  ).sort();
  const currenciesMatched =
    nativeCurrencies.length > 0 &&
    nativeCurrencies.length === saCurrencies.length &&
    nativeCurrencies.every((c, i) => c === saCurrencies[i]);

  if (!currenciesMatched) {
    blockingIssues.push(
      `Currency mismatch: native=[${nativeCurrencies.join(", ") || "none"}] vs superadverts=[${saCurrencies.join(", ") || "none"}]`
    );
  }

  const nativeDateSpan = analyzeDateSpan(
    nativeRows.map((r) => r.date),
    tol.minConsecutiveDays
  );
  if (!nativeDateSpan.meetsMinimumDays) {
    blockingIssues.push(
      `Minimum consecutive days not met: found ${nativeDateSpan.maxConsecutiveDays} consecutive day(s) in native export (required >= ${tol.minConsecutiveDays}).`
    );
  }
  if (nativeDateSpan.missingDatesInSpan.length > 0) {
    blockingIssues.push(
      `Date gap(s) inside native export span: ${nativeDateSpan.missingDatesInSpan.join(", ")}`
    );
  }

  const allDates = Array.from(
    new Set([...nativeRows.map((r) => r.date), ...superadvertsRows.map((r) => r.date)])
  ).sort();

  const nativeByDate = new Map<string, MetricAggregate>();
  const saByDate = new Map<string, MetricAggregate>();
  const totalsNative = emptyAggregate();
  const totalsSa = emptyAggregate();

  const campaignMap = new Map<
    string,
    {
      date: string;
      campaignKey: string;
      campaignName: string;
      native: MetricAggregate;
      superadverts: MetricAggregate;
    }
  >();

  const hasStableIds =
    nativeRows.some((r) => r.campaignId && !r.campaignId.startsWith("csv_")) &&
    superadvertsRows.some((r) => r.campaignId && !r.campaignId.startsWith("csv_"));

  const getCampaignMatchKey = (row: ReconciliationRow) =>
    hasStableIds ? normalizeCampaignKey(row) : `name:${row.campaignName.trim().toLowerCase()}`;

  for (const row of nativeRows) {
    const agg = nativeByDate.get(row.date) ?? emptyAggregate();
    addToAggregate(agg, row);
    nativeByDate.set(row.date, agg);
    addToAggregate(totalsNative, row);

    const cKey = getCampaignMatchKey(row);
    const mapKey = `${row.date}::${cKey}`;
    const entry = campaignMap.get(mapKey) ?? {
      date: row.date,
      campaignKey: cKey,
      campaignName: row.campaignName,
      native: emptyAggregate(),
      superadverts: emptyAggregate(),
    };
    addToAggregate(entry.native, row);
    campaignMap.set(mapKey, entry);
  }

  for (const row of superadvertsRows) {
    const agg = saByDate.get(row.date) ?? emptyAggregate();
    addToAggregate(agg, row);
    saByDate.set(row.date, agg);
    addToAggregate(totalsSa, row);

    const cKey = getCampaignMatchKey(row);
    const mapKey = `${row.date}::${cKey}`;
    const entry = campaignMap.get(mapKey) ?? {
      date: row.date,
      campaignKey: cKey,
      campaignName: row.campaignName,
      native: emptyAggregate(),
      superadverts: emptyAggregate(),
    };
    addToAggregate(entry.superadverts, row);
    campaignMap.set(mapKey, entry);
  }

  const daily: DailyReconciliationRow[] = allDates.map((date) => {
    const nativeAgg = nativeByDate.get(date) ?? emptyAggregate();
    const saAgg = saByDate.get(date) ?? emptyAggregate();
    const diff = computeDiff(nativeAgg, saAgg);
    const issues = checkDiffIssues(diff, tol);
    if (!nativeByDate.has(date)) {
      issues.push("Extra date present in SuperAdverts not found in native export");
    }
    if (!saByDate.has(date)) {
      issues.push("Missing date in SuperAdverts");
    }
    return {
      date,
      native: nativeAgg,
      superadverts: saAgg,
      diff,
      passed: issues.length === 0,
      issues,
    };
  });

  for (const day of daily) {
    if (!day.passed) {
      blockingIssues.push(`${day.date}: ${day.issues.join("; ")}`);
    }
  }

  const campaignVariances: CampaignVarianceRow[] = [];
  for (const entry of Array.from(campaignMap.values()).sort((a, b) =>
    `${a.date}:${a.campaignName}`.localeCompare(`${b.date}:${b.campaignName}`)
  )) {
    const diff = computeDiff(entry.native, entry.superadverts);
    const issues = checkDiffIssues(diff, tol);
    if (issues.length > 0) {
      campaignVariances.push({
        date: entry.date,
        campaignKey: entry.campaignKey,
        campaignName: entry.campaignName,
        native: entry.native,
        superadverts: entry.superadverts,
        diff,
        issues,
      });
    }
  }

  if (campaignVariances.length > 0 && blockingIssues.every((i) => !i.includes("variance"))) {
    blockingIssues.push(
      `${campaignVariances.length} campaign-day row(s) had variances even though daily totals netted out.`
    );
  }

  const totalsDiff = computeDiff(totalsNative, totalsSa);
  const totalIssues = checkDiffIssues(totalsDiff, tol);
  for (const issue of totalIssues) {
    blockingIssues.push(`Aggregate total: ${issue}`);
  }

  const passed = blockingIssues.length === 0 && daily.length > 0 && campaignVariances.length === 0;

  return {
    passed,
    platform: context.platform,
    accountTimezone: context.accountTimezone ?? "Asia/Kolkata",
    conversionEvent: context.conversionEvent ?? "Default account conversions",
    attributionWindow: context.attributionWindow ?? "Platform default",
    currencies: {
      native: nativeCurrencies,
      superadverts: saCurrencies,
      matched: currenciesMatched,
    },
    dateWindow: nativeDateSpan,
    totals: {
      native: totalsNative,
      superadverts: totalsSa,
      diff: totalsDiff,
    },
    daily,
    campaignVariances,
    blockingIssues,
    notes,
  };
}

export function buildReconciliationMarkdown(report: ReconciliationReport): string {
  const lines: string[] = [
    `# 7-Day Reconciliation Report (${report.platform})`,
    "",
    `- **Verdict:** ${report.passed ? "PASS (100% Match)" : "FAIL (Variances Found)"}`,
    `- **Window:** ${report.dateWindow.since ?? "N/A"} to ${report.dateWindow.until ?? "N/A"} (${report.dateWindow.maxConsecutiveDays} consecutive day(s))`,
    `- **Account Timezone:** ${report.accountTimezone}`,
    `- **Currency:** Native=[${report.currencies.native.join(", ")}] vs SuperAdverts=[${report.currencies.superadverts.join(", ")}]`,
    `- **Conversion Event:** ${report.conversionEvent}`,
    `- **Attribution Window:** ${report.attributionWindow}`,
    "",
    "## Aggregate Totals",
    "",
    "| Metric | Native Export | SuperAdverts | Delta |",
    "| --- | ---: | ---: | ---: |",
    `| Spend | ${report.totals.native.spend.toFixed(2)} | ${report.totals.superadverts.spend.toFixed(2)} | ${report.totals.diff.spendDelta.toFixed(2)} |`,
    `| Impressions | ${report.totals.native.impressions} | ${report.totals.superadverts.impressions} | ${report.totals.diff.impressionsDelta} |`,
    `| Clicks | ${report.totals.native.clicks} | ${report.totals.superadverts.clicks} | ${report.totals.diff.clicksDelta} |`,
    `| Conversions | ${report.totals.native.conversions.toFixed(2)} | ${report.totals.superadverts.conversions.toFixed(2)} | ${report.totals.diff.conversionsDelta.toFixed(2)} |`,
  ];

  if (report.totals.diff.conversionValueDelta !== null) {
    lines.push(
      `| Conversion Value | ${report.totals.native.conversionValue.toFixed(2)} | ${report.totals.superadverts.conversionValue.toFixed(2)} | ${report.totals.diff.conversionValueDelta.toFixed(2)} |`
    );
  }

  lines.push("", "## Daily Breakdown", "");
  lines.push(
    "| Date | Native Spend | SA Spend | Native Impr | SA Impr | Native Clicks | SA Clicks | Native Conv | SA Conv | Status |"
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |");

  for (const d of report.daily) {
    lines.push(
      `| ${d.date} | ${d.native.spend.toFixed(2)} | ${d.superadverts.spend.toFixed(2)} | ${d.native.impressions} | ${d.superadverts.impressions} | ${d.native.clicks} | ${d.superadverts.clicks} | ${d.native.conversions.toFixed(2)} | ${d.superadverts.conversions.toFixed(2)} | ${d.passed ? "PASS" : `FAIL (${d.issues.join("; ")})`} |`
    );
  }

  if (report.campaignVariances.length > 0) {
    lines.push("", "## Campaign-Day Variances", "");
    lines.push("| Date | Campaign | Issues |");
    lines.push("| --- | --- | --- |");
    for (const v of report.campaignVariances) {
      lines.push(`| ${v.date} | ${v.campaignName} | ${v.issues.join("; ")} |`);
    }
  }

  if (report.blockingIssues.length > 0) {
    lines.push("", "## Blocking Issues", "");
    for (const issue of report.blockingIssues) {
      lines.push(`- ${issue}`);
    }
  }

  lines.push("", "## Notes", "");
  for (const note of report.notes) {
    lines.push(`- ${note}`);
  }

  return `${lines.join("\n")}\n`;
}

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

async function loadSuperAdvertsRowsFromDb(input: {
  clientId: string;
  platform: Platform;
  since: string;
  until: string;
  defaultCurrency: string;
}): Promise<{ rows: ReconciliationRow[]; accountTimezone?: string }> {
  const { prisma } = await import("@/lib/prisma");
  const sinceDate = new Date(`${input.since}T00:00:00.000Z`);
  const untilDate = new Date(`${input.until}T23:59:59.999Z`);

  const [metrics, link] = await Promise.all([
    prisma.campaignMetric.findMany({
      where: {
        clientId: input.clientId,
        platform: input.platform,
        date: { gte: sinceDate, lte: untilDate },
      },
      orderBy: [{ date: "asc" }, { campaignId: "asc" }],
    }),
    prisma.adAccountLink.findFirst({
      where: { clientId: input.clientId, provider: input.platform },
      select: { timezone: true, currency: true },
    }),
  ]);

  const rows: ReconciliationRow[] = metrics.map((m) => ({
    date: m.date.toISOString().slice(0, 10),
    campaignId: m.campaignId,
    campaignName: m.campaignName ?? m.campaignId,
    spend: round2(Number(m.spend)),
    impressions: m.impressions,
    clicks: m.clicks,
    conversions: round2(Number(m.conversions)),
    conversionValue: m.conversionValue !== null ? round2(Number(m.conversionValue)) : null,
    currency: (m.currency ?? link?.currency ?? input.defaultCurrency).toUpperCase(),
  }));

  await prisma.$disconnect();
  return { rows, accountTimezone: link?.timezone ?? undefined };
}

async function runCli() {
  const args = process.argv.slice(2);
  const platformRaw = (getArg(args, "--platform") ?? "").toUpperCase();
  const nativePath = getArg(args, "--native");
  const superadvertsCsvPath = getArg(args, "--superadverts");
  const clientId = getArg(args, "--client-id");
  const currency = (getArg(args, "--currency") ?? "INR").toUpperCase();
  const timezone = getArg(args, "--timezone");
  const conversionEvent = getArg(args, "--conversion-event");
  const attributionWindow = getArg(args, "--attribution-window");
  const outMd = getArg(args, "--out-md");
  const outJson = getArg(args, "--out-json");
  const minDays = Number(getArg(args, "--min-days") ?? "7");

  if (!nativePath || (platformRaw !== "GOOGLE" && platformRaw !== "META") || (!superadvertsCsvPath && !clientId)) {
    console.error(
      [
        "Usage:",
        "  npx tsx scripts/reconcile-7day-exports.ts --platform GOOGLE|META --native <native.csv> --client-id <clientId> [--timezone Asia/Kolkata] [--currency INR] [--conversion-event Lead] [--attribution-window '7-day click'] [--out-md report.md] [--out-json report.json]",
        "  npx tsx scripts/reconcile-7day-exports.ts --platform GOOGLE|META --native <native.csv> --superadverts <sa.csv> [--currency INR] [--out-md report.md]",
      ].join("\n")
    );
    process.exit(1);
  }

  const platform = platformRaw as Platform;
  const nativeCsvText = fs.readFileSync(path.resolve(nativePath), "utf8");
  const parsedNative = parseNativeExportCsv({
    csvText: nativeCsvText,
    platform,
    defaultCurrency: currency,
  });

  if (parsedNative.errors.length > 0 && parsedNative.rows.length === 0) {
    console.error("Failed to parse native CSV:", parsedNative.errors.join("; "));
    process.exit(1);
  }

  let superadvertsRows: ReconciliationRow[] = [];
  let resolvedTimezone = timezone;

  if (superadvertsCsvPath) {
    const saCsvText = fs.readFileSync(path.resolve(superadvertsCsvPath), "utf8");
    const parsedSa = parseNativeExportCsv({
      csvText: saCsvText,
      platform,
      defaultCurrency: currency,
    });
    if (parsedSa.errors.length > 0 && parsedSa.rows.length === 0) {
      console.error("Failed to parse SuperAdverts CSV:", parsedSa.errors.join("; "));
      process.exit(1);
    }
    superadvertsRows = parsedSa.rows;
  } else if (clientId) {
    const dates = parsedNative.rows.map((r) => r.date).sort();
    const since = dates[0];
    const until = dates[dates.length - 1];
    if (!since || !until) {
      console.error("Native CSV contained no valid dated rows.");
      process.exit(1);
    }
    const dbResult = await loadSuperAdvertsRowsFromDb({
      clientId,
      platform,
      since,
      until,
      defaultCurrency: currency,
    });
    superadvertsRows = dbResult.rows;
    if (!resolvedTimezone && dbResult.accountTimezone) {
      resolvedTimezone = dbResult.accountTimezone;
    }
  }

  const report = reconcileMetricRows(parsedNative.rows, superadvertsRows, {
    platform,
    accountTimezone: resolvedTimezone,
    conversionEvent,
    attributionWindow,
    tolerances: {
      minConsecutiveDays: Number.isFinite(minDays) && minDays > 0 ? minDays : 7,
    },
  });

  const md = buildReconciliationMarkdown(report);
  console.log(md);

  if (outMd) {
    fs.writeFileSync(path.resolve(outMd), md, "utf8");
  }
  if (outJson) {
    fs.writeFileSync(path.resolve(outJson), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  process.exit(report.passed ? 0 : 2);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
