import { createHash } from "crypto";
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { calculateCpa, calculateRoas } from "@/lib/services/analytics";

export type ImportSourceType = "CSV_IMPORT" | "SHEETS_IMPORT";

export interface ImportColumnMap {
  date?: string;
  campaignId?: string;
  campaignName?: string;
  spend?: string;
  impressions?: string;
  clicks?: string;
  conversions?: string;
  conversionValue?: string;
  currency?: string;
}

export interface ParsedMetricRow {
  campaignId: string;
  campaignName: string;
  date: Date;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number | null;
  currency: string;
}

export interface ImportMetricsResult {
  imported: number;
  skipped: number;
  errors: string[];
  sourceType: ImportSourceType;
  dateRange: { since: string; until: string } | null;
}

export const GOOGLE_ADS_SHEETS_SCRIPT_TEMPLATE = `// Paste into Google Ads -> Tools -> Bulk Actions -> Scripts (Read-Only Export)
// Replace SPREADSHEET_URL with an agency-owned Google Sheet URL.
function main() {
  var SPREADSHEET_URL = "PASTE_YOUR_GOOGLE_SHEET_URL_HERE";
  var sheet = SpreadsheetApp.openByUrl(SPREADSHEET_URL).getActiveSheet();
  sheet.clear();
  sheet.appendRow(["Day", "Campaign ID", "Campaign", "Cost", "Impressions", "Clicks", "Conversions", "Conv. value", "Currency"]);
  var query = "SELECT segments.date, campaign.id, campaign.name, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value, customer.currency_code FROM campaign WHERE segments.date DURING LAST_30_DAYS";
  var rows = AdsApp.search(query);
  while (rows.hasNext()) {
    var r = rows.next();
    sheet.appendRow([
      r.segments.date,
      r.campaign.id,
      r.campaign.name,
      (Number(r.metrics.costMicros || 0) / 1000000).toFixed(2),
      Number(r.metrics.impressions || 0),
      Number(r.metrics.clicks || 0),
      Number(r.metrics.conversions || 0),
      r.metrics.conversionsValue != null ? Number(r.metrics.conversionsValue) : "",
      r.customer.currencyCode || "INR"
    ]);
  }
}`;

export function parseCsvRows(csvText: string): string[][] {
  const clean = csvText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.length > 0));
}

const normalizeHeader = (header: string) =>
  header
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const HEADER_ALIASES: Record<keyof ImportColumnMap, string[]> = {
  date: ["day", "date", "reporting starts", "date start", "segment date"],
  campaignId: ["campaign id", "campaign_id"],
  campaignName: ["campaign name", "campaign", "campaign_name"],
  spend: ["amount spent", "cost", "spend", "ad spend", "cost inr"],
  impressions: ["impressions", "impr"],
  clicks: ["clicks", "link clicks", "clicks all"],
  conversions: ["conversions", "results", "leads", "purchases", "website leads"],
  conversionValue: [
    "conv value",
    "conversion value",
    "purchase conversion value",
    "purchases conversion value",
    "all conv value",
    "revenue",
  ],
  currency: ["currency", "currency code"],
};

function findHeaderIndex(
  headers: string[],
  field: keyof ImportColumnMap,
  explicitName?: string
): number {
  const normalizedHeaders = headers.map(normalizeHeader);

  if (explicitName) {
    const exactTarget = explicitName.trim().toLowerCase();
    const exactIdx = headers.findIndex((h) => h.trim().toLowerCase() === exactTarget);
    if (exactIdx !== -1) return exactIdx;

    const normTarget = normalizeHeader(explicitName);
    const normIdx = normalizedHeaders.findIndex((h) => h === normTarget);
    if (normIdx !== -1) return normIdx;
  }

  for (const alias of HEADER_ALIASES[field]) {
    const idx = normalizedHeaders.findIndex((h) => h === alias);
    if (idx !== -1) return idx;
  }
  return -1;
}

const parseNumeric = (raw: string | undefined): number | null => {
  if (!raw) return null;
  const cleaned = raw.replace(/[₹$€£,\s%]/g, "").trim();
  if (!cleaned || cleaned === "--" || cleaned.toLowerCase() === "n/a") {
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
};

const parseDateCell = (raw: string | undefined): Date | null => {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const d = new Date(`${trimmed}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    const year = Number(dmy[3]);
    // Prefer DD/MM/YYYY when first > 12 or Indian format; handle MM/DD/YYYY if second > 12
    const month = second > 12 ? first : second;
    const day = second > 12 ? second : first;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T00:00:00.000Z`;
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }
  const fallback = new Date(trimmed);
  if (Number.isNaN(fallback.getTime())) {
    return null;
  }
  const ymd = fallback.toISOString().slice(0, 10);
  return new Date(`${ymd}T00:00:00.000Z`);
};

const syntheticCampaignId = (platform: Platform, campaignName: string): string => {
  const hash = createHash("sha256")
    .update(`${platform}:${campaignName.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 12);
  return `csv_${hash}`;
};

export function parseCampaignCsv(input: {
  csvText: string;
  platform: Platform;
  defaultCurrency?: string;
  columnMap?: ImportColumnMap;
}): { rows: ParsedMetricRow[]; skipped: number; errors: string[] } {
  const rawRows = parseCsvRows(input.csvText);
  if (rawRows.length < 2) {
    return {
      rows: [],
      skipped: 0,
      errors: ["CSV must contain a header row and at least one data row."],
    };
  }

  // Google Ads exports sometimes include 1-2 title/date preamble rows before headers
  let headerRowIndex = 0;
  for (let i = 0; i < Math.min(rawRows.length, 5); i += 1) {
    const dateIdx = findHeaderIndex(rawRows[i], "date", input.columnMap?.date);
    const spendIdx = findHeaderIndex(rawRows[i], "spend", input.columnMap?.spend);
    if (dateIdx !== -1 && spendIdx !== -1) {
      headerRowIndex = i;
      break;
    }
  }

  const headers = rawRows[headerRowIndex];
  const idx = {
    date: findHeaderIndex(headers, "date", input.columnMap?.date),
    campaignId: findHeaderIndex(headers, "campaignId", input.columnMap?.campaignId),
    campaignName: findHeaderIndex(headers, "campaignName", input.columnMap?.campaignName),
    spend: findHeaderIndex(headers, "spend", input.columnMap?.spend),
    impressions: findHeaderIndex(headers, "impressions", input.columnMap?.impressions),
    clicks: findHeaderIndex(headers, "clicks", input.columnMap?.clicks),
    conversions: findHeaderIndex(headers, "conversions", input.columnMap?.conversions),
    conversionValue: findHeaderIndex(headers, "conversionValue", input.columnMap?.conversionValue),
    currency: findHeaderIndex(headers, "currency", input.columnMap?.currency),
  };

  if (idx.date === -1 || idx.spend === -1 || (idx.campaignId === -1 && idx.campaignName === -1)) {
    return {
      rows: [],
      skipped: 0,
      errors: [
        "Could not detect required columns (Date/Day, Campaign/Campaign ID, and Cost/Amount spent).",
      ],
    };
  }

  const byKey = new Map<string, ParsedMetricRow>();
  const errors: string[] = [];
  let skipped = 0;
  const fallbackCurrency = (input.defaultCurrency || "INR").toUpperCase();
  const isSummaryRowLabel = (label: string) =>
    /^total(\s*:.*|\s+account|\s+filtered|\s+results|\s+all)?$/i.test(label.trim());

  for (let r = headerRowIndex + 1; r < rawRows.length; r += 1) {
    const cells = rawRows[r] ?? [];
    const dateVal = parseDateCell(cells[idx.date]);
    const rawName = (idx.campaignName !== -1 ? cells[idx.campaignName] : "")?.trim() ?? "";
    const rawId = (idx.campaignId !== -1 ? cells[idx.campaignId] : "")?.trim() ?? "";

    // Skip Google/Meta summary "Total" rows without dropping legitimate names like "Total Fitness"
    if (!dateVal || isSummaryRowLabel(rawName) || (!rawName && !rawId)) {
      skipped += 1;
      continue;
    }

    const spend = parseNumeric(cells[idx.spend]);
    if (spend === null || spend < 0) {
      skipped += 1;
      errors.push(`Row ${r + 1}: invalid spend value.`);
      continue;
    }

    const campaignName = rawName || `Campaign ${rawId}`;
    const campaignId = rawId || syntheticCampaignId(input.platform, campaignName);
    const impressions = Math.max(
      0,
      Math.round((idx.impressions !== -1 ? parseNumeric(cells[idx.impressions]) : null) ?? 0)
    );
    const clicks = Math.max(
      0,
      Math.round((idx.clicks !== -1 ? parseNumeric(cells[idx.clicks]) : null) ?? 0)
    );
    const conversions = Math.max(
      0,
      (idx.conversions !== -1 ? parseNumeric(cells[idx.conversions]) : null) ?? 0
    );
    const conversionValue =
      idx.conversionValue !== -1 ? parseNumeric(cells[idx.conversionValue]) : null;
    const currency =
      (idx.currency !== -1 && cells[idx.currency] ? cells[idx.currency] : fallbackCurrency)
        .trim()
        .toUpperCase();

    const dedupeKey = `${campaignId}::${dateVal.toISOString().slice(0, 10)}`;
    const existing = byKey.get(dedupeKey);
    if (existing) {
      existing.spend += spend;
      existing.impressions += impressions;
      existing.clicks += clicks;
      existing.conversions += conversions;
      if (conversionValue !== null) {
        existing.conversionValue = (existing.conversionValue ?? 0) + conversionValue;
      }
    } else {
      byKey.set(dedupeKey, {
        campaignId,
        campaignName,
        date: dateVal,
        spend,
        impressions,
        clicks,
        conversions,
        conversionValue,
        currency,
      });
    }
  }

  return { rows: Array.from(byKey.values()), skipped, errors };
}

export class MetricImportService {
  static async importCsvForClient(input: {
    clientId: string;
    platform: Platform;
    csvText: string;
    sourceType?: ImportSourceType;
    defaultCurrency?: string;
    columnMap?: ImportColumnMap;
  }): Promise<ImportMetricsResult> {
    const sourceType: ImportSourceType = input.sourceType ?? "CSV_IMPORT";
    const parsed = parseCampaignCsv({
      csvText: input.csvText,
      platform: input.platform,
      defaultCurrency: input.defaultCurrency,
      columnMap: input.columnMap,
    });

    if (parsed.rows.length === 0) {
      return {
        imported: 0,
        skipped: parsed.skipped,
        errors: parsed.errors,
        sourceType,
        dateRange: null,
      };
    }

    const syncedAt = new Date();
    let minDate = parsed.rows[0].date;
    let maxDate = parsed.rows[0].date;

    for (const row of parsed.rows) {
      if (row.date < minDate) minDate = row.date;
      if (row.date > maxDate) maxDate = row.date;

      const roas = calculateRoas(row.spend, row.conversionValue);
      const cpa = calculateCpa(row.spend, row.conversions);

      await prisma.campaignMetric.upsert({
        where: {
          clientId_platform_campaignId_date: {
            clientId: input.clientId,
            platform: input.platform,
            campaignId: row.campaignId,
            date: row.date,
          },
        },
        update: {
          campaignName: row.campaignName,
          spend: row.spend,
          impressions: row.impressions,
          clicks: row.clicks,
          conversions: row.conversions,
          conversionValue: row.conversionValue,
          currency: row.currency,
          sourceType,
          syncedAt,
          roas,
          cpa,
        },
        create: {
          clientId: input.clientId,
          platform: input.platform,
          campaignId: row.campaignId,
          campaignName: row.campaignName,
          date: row.date,
          spend: row.spend,
          impressions: row.impressions,
          clicks: row.clicks,
          conversions: row.conversions,
          conversionValue: row.conversionValue,
          currency: row.currency,
          sourceType,
          syncedAt,
          roas,
          cpa,
        },
      });
    }

    return {
      imported: parsed.rows.length,
      skipped: parsed.skipped,
      errors: parsed.errors,
      sourceType,
      dateRange: {
        since: minDate.toISOString().slice(0, 10),
        until: maxDate.toISOString().slice(0, 10),
      },
    };
  }
}
