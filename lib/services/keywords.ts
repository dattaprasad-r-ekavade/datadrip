import { createHash } from "crypto";
import type { AIProvider } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AuditLogService } from "@/lib/services/audit";
import {
  enforcePromptBudget,
  runWithResponseCache,
  WORKFLOW_BUDGETS,
} from "@/lib/services/ai/router";
import { callOpenAI } from "@/lib/services/ai/providers/openai";
import { callAnthropic } from "@/lib/services/ai/providers/anthropic";
import { callGemini } from "@/lib/services/ai/providers/gemini";
import { callAzureOpenAI } from "@/lib/services/ai/providers/azure";
import {
  fetchGoogleKeywordIdeas,
  fetchGoogleSearchTerms,
  type GoogleKeywordIdeasResponse,
} from "@/lib/integrations/google-ads";

export type KeywordMetricsSource =
  | "SEARCH_TERM_CSV"
  | "GOOGLE_SEARCH_TERM_API"
  | "GOOGLE_KEYWORD_PLANNER"
  | "AI_EXPANSION";

export type KeywordIntent =
  | "TRANSACTIONAL"
  | "COMMERCIAL"
  | "INFORMATIONAL"
  | "BRAND"
  | "NEGATIVE_CANDIDATE";

export type KeywordMatchType = "EXACT" | "PHRASE" | "NEGATIVE";
export type KeywordIdeaStatus = "ACTIVE" | "APPROVED_NEGATIVE" | "DISMISSED" | "EXPORTED";

export const MAX_CSV_BYTES = 2 * 1024 * 1024; // 2MB
export const MAX_CSV_ROWS = 5_000;
export const MAX_TERM_CHARS = 250;

export interface ParsedSearchTermRow {
  searchTerm: string;
  campaignName: string | null;
  adGroupName: string | null;
  impressions: number | null;
  clicks: number | null;
  spendMicros: number | null;
  conversions: number | null;
}

export interface KeywordCandidateInput {
  keyword: string;
  campaignName?: string | null;
  adGroupName?: string | null;
  metricsSource: KeywordMetricsSource;
  impressions?: number | null;
  clicks?: number | null;
  spendMicros?: number | null;
  conversions?: number | null;
  avgMonthlySearches?: number | null;
  competitionIndex?: number | null;
  lowTopOfPageBidMicros?: number | null;
  highTopOfPageBidMicros?: number | null;
}

export interface ClusteredKeywordIdea {
  keyword: string;
  campaignName: string | null;
  adGroupName: string | null;
  intent: KeywordIntent;
  matchTypeSuggestion: KeywordMatchType;
  metricsSource: KeywordMetricsSource;
  impressions: number | null;
  clicks: number | null;
  spendMicros: number | null;
  conversions: number | null;
  avgMonthlySearches: number | null;
  competitionIndex: number | null;
  lowTopOfPageBidMicros: number | null;
  highTopOfPageBidMicros: number | null;
  isNegativeCandidate: boolean;
  negativeReason: string | null;
}

const SUMMARY_EXACT_TERMS = new Set([
  "total",
  "total:",
  "total account",
  "total: account",
  "total - account",
  "grand total",
  "summary",
  "total all",
  "total: all",
]);

const NEGATIVE_INTENT_MODIFIERS = [
  "free",
  "free download",
  "jobs",
  "job",
  "career",
  "careers",
  "salary",
  "salaries",
  "internship",
  "internships",
  "vacancy",
  "vacancies",
  "hiring",
  "recruitment",
  "torrent",
  "crack",
  "cracked",
  "pirated",
  "mod apk",
  "pdf download",
  "wikipedia",
  "youtube",
  "login",
  "sign in",
];

const TRANSACTIONAL_MODIFIERS = [
  "buy",
  "price",
  "pricing",
  "cost",
  "quote",
  "book",
  "booking",
  "order",
  "hire",
  "near me",
  "enroll",
  "apply",
  "demo",
  "trial",
  "fees",
  "package",
  "packages",
  "clinic",
  "agency",
  "service",
  "services",
  "software",
  "course",
  "consultation",
  "appointment",
  "shop",
  "store",
  "dealer",
  "provider",
  "company",
];

const INFORMATIONAL_MODIFIERS = [
  "what is",
  "what are",
  "how to",
  "how does",
  "why",
  "guide",
  "tutorial",
  "tips",
  "meaning",
  "definition",
  "examples",
  "blog",
  "article",
  "checklist",
  "benefits of",
  "symptoms",
];

const COMMERCIAL_MODIFIERS = [
  "best",
  "top",
  "vs",
  "versus",
  "compare",
  "comparison",
  "review",
  "reviews",
  "alternative",
  "alternatives",
  "affordable",
  "recommended",
  "rated",
  "leading",
];

/**
 * Decodes UTF-8, UTF-8 BOM, UTF-16LE, or UTF-16BE inputs (Buffer or string)
 * while enforcing the strict 2MB byte cap before parsing.
 */
export function decodeCsvInput(input: string | Buffer, maxBytes = MAX_CSV_BYTES): string {
  if (Buffer.isBuffer(input)) {
    if (input.byteLength > maxBytes) {
      throw new Error(`CSV file exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))}MB`);
    }
    if (input.length >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) {
      return input.subarray(3).toString("utf8");
    }
    if (input.length >= 2 && input[0] === 0xff && input[1] === 0xfe) {
      return input.subarray(2).toString("utf16le");
    }
    if (input.length >= 2 && input[0] === 0xfe && input[1] === 0xff) {
      const body = Buffer.from(input.subarray(2));
      for (let i = 0; i + 1 < body.length; i += 2) {
        const tmp = body[i];
        body[i] = body[i + 1];
        body[i + 1] = tmp;
      }
      return body.toString("utf16le");
    }
    // Heuristic for BOM-less UTF-16 buffers
    if (input.length >= 4 && input[1] === 0x00 && input[3] === 0x00) {
      return input.toString("utf16le");
    }
    if (input.length >= 4 && input[0] === 0x00 && input[2] === 0x00) {
      const body = Buffer.from(input);
      for (let i = 0; i + 1 < body.length; i += 2) {
        const tmp = body[i];
        body[i] = body[i + 1];
        body[i + 1] = tmp;
      }
      return body.toString("utf16le");
    }
    return input.toString("utf8");
  }

  if (Buffer.byteLength(input, "utf8") > maxBytes) {
    throw new Error(`CSV input exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))}MB`);
  }

  let text = input;
  if (text.startsWith("\uFFFE")) {
    // Byte-swapped UTF-16 string representation
    const swapped = Buffer.alloc(text.length * 2);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      swapped[i * 2] = (code >> 8) & 0xff;
      swapped[i * 2 + 1] = code & 0xff;
    }
    text = swapped.subarray(2).toString("utf16le");
  }
  return text.replace(/^\uFEFF/, "").replace(/\u0000/g, "");
}

/**
 * Parses CSV or TSV rows supporting quoted multiline fields and escaped double quotes.
 */
function parseDelimitedRows(text: string, delimiter: "," | "\t" = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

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
    } else if (ch === delimiter) {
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

const SEARCH_TERM_HEADER_ALIASES = new Set([
  "search term",
  "search terms",
  "keyword",
  "keywords",
  "search query",
  "query",
  "term",
]);

const HEADER_ALIASES = {
  searchTerm: ["search term", "search terms", "keyword", "keywords", "search query", "query", "term"],
  campaignName: ["campaign", "campaign name"],
  adGroupName: ["ad group", "ad group name"],
  impressions: ["impressions", "impr"],
  clicks: ["clicks", "link clicks"],
  cost: ["cost", "spend", "amount spent", "cost inr", "cost usd"],
  costMicros: ["cost micros"],
  conversions: ["conversions", "conv", "results", "leads", "purchases"],
} as const;

function findColumnIndex(headers: string[], aliases: readonly string[]): number {
  const normalized = headers.map(normalizeHeader);
  for (const alias of aliases) {
    const idx = normalized.findIndex((h) => h === alias);
    if (idx !== -1) return idx;
  }
  return -1;
}

function parseLocalizedNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  let cleaned = raw.trim();
  if (!cleaned || cleaned === "--" || cleaned === "-" || cleaned.toLowerCase() === "n/a") {
    return null;
  }
  // Strip currency symbols/codes & whitespace
  cleaned = cleaned.replace(/[₹$€£¥\s]/g, "").replace(/^(INR|USD|EUR|GBP)/i, "").trim();
  if (!cleaned) return null;

  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");

  if (hasComma && hasDot) {
    const lastComma = cleaned.lastIndexOf(",");
    const lastDot = cleaned.lastIndexOf(".");
    if (lastComma > lastDot) {
      // European style: 1.234,56
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      // US / Indian style: 1,25,000.50
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (hasComma) {
    const parts = cleaned.split(",");
    // e.g. "2,5" or "2,50" where decimal comma is used vs "1,000"
    if (parts.length === 2 && parts[1].length > 0 && parts[1].length <= 2) {
      cleaned = `${parts[0]}.${parts[1]}`;
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  }

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Redacts email addresses and Indian / international phone numbers before persistence or logging.
 */
export function redactSearchTermPii(term: string): string {
  return term
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[REDACTED_EMAIL]")
    .replace(/(?:\+?91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}\b/g, "[REDACTED_PHONE]")
    .replace(
      /(?:\+|00)\d{1,3}[\s.-]?(?:\(?\d{2,4}\)?[\s.-]?){2,4}\d{2,4}\b/g,
      "[REDACTED_PHONE]"
    )
    .replace(/\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b/g, "[REDACTED_PHONE]")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Detects genuine Google Ads export summary rows (`Total`, `Total: ...`, `Total account`)
 * without dropping legitimate keywords like `"Total gym"` or `"Total care clinic"`.
 */
export function isSummarySearchTermRow(term: string): boolean {
  const trimmed = term.replace(/\s+/g, " ").trim().toLowerCase();
  if (!trimmed) return true;
  if (SUMMARY_EXACT_TERMS.has(trimmed)) return true;
  if (/^total\s*:/.test(trimmed)) return true;
  if (/^total\s*-\s*account$/.test(trimmed)) return true;
  if (/^total\s*\(.*\)$/.test(trimmed)) return true;
  if (/^grand\s+total(?:\s*:.*)?$/.test(trimmed)) return true;
  return false;
}

function clampSearchTerm(term: string, maxChars = MAX_TERM_CHARS): string {
  const clean = term.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars).trim();
}

/**
 * Parses Google Ads Search Terms CSV exports with BOM/UTF-16 support, preamble skipping,
 * summary row filtering, PII redaction, localized currency parsing, and strict size caps.
 */
export function parseSearchTermsCsv(
  input: string | Buffer,
  options?: { maxBytes?: number; maxRows?: number; maxTermChars?: number }
): ParsedSearchTermRow[] {
  const maxBytes = options?.maxBytes ?? MAX_CSV_BYTES;
  const maxRows = options?.maxRows ?? MAX_CSV_ROWS;
  const maxTermChars = options?.maxTermChars ?? MAX_TERM_CHARS;

  const decoded = decodeCsvInput(input, maxBytes);
  const commaRows = parseDelimitedRows(decoded, ",");
  const sampleLines = decoded.split(/\r?\n/).slice(0, 10).join("\n");
  const useTab =
    commaRows.every((r) => r.length <= 1) && sampleLines.includes("\t");
  const rows = useTab ? parseDelimitedRows(decoded, "\t") : commaRows;

  if (rows.length === 0) {
    throw new Error("CSV contains no rows");
  }

  let headerRowIdx = -1;
  const scanLimit = Math.min(rows.length, 25);
  for (let i = 0; i < scanLimit; i += 1) {
    const normalizedCells = rows[i].map(normalizeHeader);
    if (normalizedCells.some((c) => SEARCH_TERM_HEADER_ALIASES.has(c))) {
      headerRowIdx = i;
      break;
    }
  }

  if (headerRowIdx === -1) {
    throw new Error("Could not locate 'Search term' or 'Keyword' header row in CSV");
  }

  const headers = rows[headerRowIdx];
  const termIdx = findColumnIndex(headers, HEADER_ALIASES.searchTerm);
  const campaignIdx = findColumnIndex(headers, HEADER_ALIASES.campaignName);
  const adGroupIdx = findColumnIndex(headers, HEADER_ALIASES.adGroupName);
  const imprIdx = findColumnIndex(headers, HEADER_ALIASES.impressions);
  const clicksIdx = findColumnIndex(headers, HEADER_ALIASES.clicks);
  const costIdx = findColumnIndex(headers, HEADER_ALIASES.cost);
  const costMicrosIdx = findColumnIndex(headers, HEADER_ALIASES.costMicros);
  const convIdx = findColumnIndex(headers, HEADER_ALIASES.conversions);

  const dataRows = rows.slice(headerRowIdx + 1);
  if (dataRows.length > maxRows) {
    throw new Error(`CSV exceeds maximum row limit of ${maxRows} rows`);
  }

  const parsed: ParsedSearchTermRow[] = [];

  for (const row of dataRows) {
    const rawTerm = row[termIdx] ?? "";
    if (isSummarySearchTermRow(rawTerm)) {
      continue;
    }

    const redacted = clampSearchTerm(redactSearchTermPii(rawTerm), maxTermChars);
    if (!redacted) {
      continue;
    }

    const campaignName = campaignIdx >= 0 && row[campaignIdx] ? row[campaignIdx].trim() : null;
    const adGroupName = adGroupIdx >= 0 && row[adGroupIdx] ? row[adGroupIdx].trim() : null;

    // Also skip rows whose campaign cell is explicitly a summary label and metrics look rolled-up with empty adGroup
    if (campaignName && /^total\s*:/i.test(campaignName) && !adGroupName) {
      continue;
    }

    const imprVal = imprIdx >= 0 ? parseLocalizedNumber(row[imprIdx]) : null;
    const clicksVal = clicksIdx >= 0 ? parseLocalizedNumber(row[clicksIdx]) : null;
    const costVal = costIdx >= 0 ? parseLocalizedNumber(row[costIdx]) : null;
    const costMicrosVal = costMicrosIdx >= 0 ? parseLocalizedNumber(row[costMicrosIdx]) : null;
    const convVal = convIdx >= 0 ? parseLocalizedNumber(row[convIdx]) : null;

    const spendMicros =
      costMicrosVal !== null
        ? Math.round(costMicrosVal)
        : costVal !== null
          ? Math.round(costVal * 1_000_000)
          : null;

    parsed.push({
      searchTerm: redacted,
      campaignName,
      adGroupName,
      impressions: imprVal !== null ? Math.round(imprVal) : null,
      clicks: clicksVal !== null ? Math.round(clicksVal) : null,
      spendMicros,
      conversions: convVal,
    });
  }

  return parsed;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesPhraseList(textLower: string, phrases: string[]): string | null {
  for (const phrase of phrases) {
    const norm = phrase.trim().toLowerCase();
    if (!norm) continue;
    const pattern = new RegExp(`(?:^|\\b)${escapeRegex(norm)}(?:\\b|$)`, "i");
    if (pattern.test(textLower)) {
      return norm;
    }
  }
  return null;
}

function enforceProvenanceMetrics(
  source: KeywordMetricsSource,
  item: KeywordCandidateInput
): Pick<
  ClusteredKeywordIdea,
  | "impressions"
  | "clicks"
  | "spendMicros"
  | "conversions"
  | "avgMonthlySearches"
  | "competitionIndex"
  | "lowTopOfPageBidMicros"
  | "highTopOfPageBidMicros"
> {
  if (source === "AI_EXPANSION") {
    return {
      impressions: null,
      clicks: null,
      spendMicros: null,
      conversions: null,
      avgMonthlySearches: null,
      competitionIndex: null,
      lowTopOfPageBidMicros: null,
      highTopOfPageBidMicros: null,
    };
  }

  if (source === "GOOGLE_KEYWORD_PLANNER") {
    return {
      impressions: null,
      clicks: null,
      spendMicros: null,
      conversions: null,
      avgMonthlySearches: item.avgMonthlySearches ?? null,
      competitionIndex: item.competitionIndex ?? null,
      lowTopOfPageBidMicros: item.lowTopOfPageBidMicros ?? null,
      highTopOfPageBidMicros: item.highTopOfPageBidMicros ?? null,
    };
  }

  // SEARCH_TERM_CSV or GOOGLE_SEARCH_TERM_API
  return {
    impressions: item.impressions ?? null,
    clicks: item.clicks ?? null,
    spendMicros: item.spendMicros ?? null,
    conversions: item.conversions ?? null,
    avgMonthlySearches: null,
    competitionIndex: null,
    lowTopOfPageBidMicros: null,
    highTopOfPageBidMicros: null,
  };
}

/**
 * Deterministic intent clustering & negative-keyword candidate mining.
 * Respects protected brand terms, click/spend thresholds, conversion-lag caveats,
 * and zero-account-conversion fallback.
 */
export function clusterAndMineKeywords(
  items: KeywordCandidateInput[],
  options?: {
    protectedBrandTerms?: string[];
    minClicksForNegative?: number;
    minSpendMicrosForNegative?: number;
  }
): ClusteredKeywordIdea[] {
  const brandTerms = (options?.protectedBrandTerms ?? [])
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const minClicks = options?.minClicksForNegative ?? 5;
  const minSpendMicros = options?.minSpendMicrosForNegative ?? 200_000_000; // 200 units

  const hasObservedPerformance = items.some(
    (i) => i.clicks !== undefined && i.clicks !== null
  );
  const totalObservedConversions = items.reduce(
    (sum, i) => sum + (i.conversions ?? 0),
    0
  );
  const zeroAccountConversionsFallback =
    hasObservedPerformance && totalObservedConversions <= 0;

  return items.map((item) => {
    const cleanKeyword = clampSearchTerm(redactSearchTermPii(item.keyword));
    const lower = cleanKeyword.toLowerCase();
    const metrics = enforceProvenanceMetrics(item.metricsSource, item);

    const matchedBrand = matchesPhraseList(lower, brandTerms);
    if (matchedBrand) {
      return {
        keyword: cleanKeyword,
        campaignName: item.campaignName ?? null,
        adGroupName: item.adGroupName ?? null,
        intent: "BRAND",
        matchTypeSuggestion: "EXACT",
        metricsSource: item.metricsSource,
        ...metrics,
        isNegativeCandidate: false,
        negativeReason: null,
      };
    }

    const clicks = metrics.clicks ?? 0;
    const spendMicros = metrics.spendMicros ?? 0;
    const conversions = metrics.conversions ?? 0;
    const matchedNegModifier = matchesPhraseList(lower, NEGATIVE_INTENT_MODIFIERS);

    let isNegativeCandidate = false;
    let negativeReason: string | null = null;

    if (matchedNegModifier && conversions <= 0) {
      isNegativeCandidate = true;
      negativeReason = zeroAccountConversionsFallback
        ? `Contains negative-intent modifier "${matchedNegModifier}". Account has 0 tracked conversions in this batch; verify conversion tracking and 7-14 day conversion lag before excluding.`
        : `Contains negative-intent modifier "${matchedNegModifier}" with 0 conversions (verify 7-14 day conversion lag before excluding).`;
    } else if (
      hasObservedPerformance &&
      !zeroAccountConversionsFallback &&
      conversions <= 0 &&
      (clicks >= minClicks || spendMicros >= minSpendMicros)
    ) {
      isNegativeCandidate = true;
      const spendUnits = (spendMicros / 1_000_000).toFixed(2);
      negativeReason = `0 conversions across ${clicks} clicks (spend ${spendUnits}); exceeds threshold (${minClicks} clicks / ${(minSpendMicros / 1_000_000).toFixed(0)} spend). Verify 7-14 day conversion lag before adding as negative.`;
    }

    if (isNegativeCandidate) {
      return {
        keyword: cleanKeyword,
        campaignName: item.campaignName ?? null,
        adGroupName: item.adGroupName ?? null,
        intent: "NEGATIVE_CANDIDATE",
        matchTypeSuggestion: "NEGATIVE",
        metricsSource: item.metricsSource,
        ...metrics,
        isNegativeCandidate: true,
        negativeReason,
      };
    }

    let intent: KeywordIntent = "COMMERCIAL";
    if (matchesPhraseList(lower, TRANSACTIONAL_MODIFIERS)) {
      intent = "TRANSACTIONAL";
    } else if (matchesPhraseList(lower, INFORMATIONAL_MODIFIERS)) {
      intent = "INFORMATIONAL";
    } else if (matchesPhraseList(lower, COMMERCIAL_MODIFIERS)) {
      intent = "COMMERCIAL";
    } else if (conversions > 0) {
      intent = "TRANSACTIONAL";
    }

    const matchTypeSuggestion: KeywordMatchType =
      conversions > 0 ? "EXACT" : "PHRASE";

    return {
      keyword: cleanKeyword,
      campaignName: item.campaignName ?? null,
      adGroupName: item.adGroupName ?? null,
      intent,
      matchTypeSuggestion,
      metricsSource: item.metricsSource,
      ...metrics,
      isNegativeCandidate: false,
      negativeReason: null,
    };
  });
}

/**
 * Neutralizes spreadsheet formula injection including leading whitespace/control characters
 * before `=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, and RFC-4180 quotes cells for CSV export.
 */
export function sanitizeCsvFormulaCell(
  value: string | number | bigint | boolean | null | undefined
): string {
  if (value === null || value === undefined) return '""';
  const str = String(value);
  const neutralized =
    /^[\t\r\n]/.test(str) || /^[\s\u0000-\u001f]*[=+\-@]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function toNullableBigInt(value: number | bigint | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value;
  if (!Number.isFinite(value)) return null;
  return BigInt(Math.round(value));
}

function microsBigIntToCurrencyString(value: bigint | number): string {
  const num = typeof value === "bigint" ? Number(value) : value;
  return (num / 1_000_000).toFixed(2);
}

export function formatClusterCsv(cluster: {
  name: string;
  intent: string;
  ideas: Array<{
    keyword: string;
    intent: string;
    matchTypeSuggestion: string;
    metricsSource: string;
    impressions: number | null;
    clicks: number | null;
    spendMicros: bigint | number | null;
    conversions: unknown;
    avgMonthlySearches: number | null;
    competitionIndex: number | null;
    lowTopOfPageBidMicros: bigint | number | null;
    highTopOfPageBidMicros: bigint | number | null;
    isNegativeCandidate: boolean;
    negativeReason: string | null;
    status: string;
  }>;
}): string {
  const headers = [
    "Cluster",
    "Intent",
    "Keyword",
    "MatchType",
    "MetricsSource",
    "Impressions",
    "Clicks",
    "Spend",
    "Conversions",
    "AvgMonthlySearches",
    "CompetitionIndex",
    "LowTopOfPageBid",
    "HighTopOfPageBid",
    "IsNegativeCandidate",
    "NegativeReason",
    "Status",
  ];

  const formatMetric = (
    source: string,
    val: bigint | number | null | undefined,
    microsToCurrency = false
  ): string => {
    if (source === "AI_EXPANSION") return "Unavailable";
    if (val === null || val === undefined) return "";
    return microsToCurrency ? microsBigIntToCurrencyString(val) : String(val);
  };

  const rows = [headers.map(sanitizeCsvFormulaCell).join(",")];
  for (const idea of cluster.ideas) {
    const convNumber =
      idea.conversions !== null && idea.conversions !== undefined
        ? Number(idea.conversions)
        : null;
    const row = [
      cluster.name,
      idea.intent,
      idea.keyword,
      idea.matchTypeSuggestion,
      idea.metricsSource,
      formatMetric(idea.metricsSource, idea.impressions),
      formatMetric(idea.metricsSource, idea.clicks),
      formatMetric(idea.metricsSource, idea.spendMicros, true),
      formatMetric(idea.metricsSource, convNumber),
      formatMetric(idea.metricsSource, idea.avgMonthlySearches),
      formatMetric(idea.metricsSource, idea.competitionIndex),
      formatMetric(idea.metricsSource, idea.lowTopOfPageBidMicros, true),
      formatMetric(idea.metricsSource, idea.highTopOfPageBidMicros, true),
      idea.isNegativeCandidate ? "YES" : "NO",
      idea.negativeReason ?? "",
      idea.status,
    ];
    rows.push(row.map(sanitizeCsvFormulaCell).join(","));
  }

  return rows.join("\n");
}

const INTENT_CLUSTER_NAMES: Record<KeywordIntent, string> = {
  TRANSACTIONAL: "High-Intent Transactional",
  COMMERCIAL: "Commercial Investigation",
  INFORMATIONAL: "Informational & Top-of-Funnel",
  BRAND: "Protected Brand Terms",
  NEGATIVE_CANDIDATE: "Negative Keyword Candidates",
};

function expandSeedsDeterministically(
  seeds: string[],
  language: string,
  geography: string
): string[] {
  const geoSuffix = geography.trim() && geography.trim().toLowerCase() !== "global"
    ? geography.trim()
    : "";
  const expanded = new Set<string>();

  for (const rawSeed of seeds) {
    const seed = clampSearchTerm(redactSearchTermPii(rawSeed));
    if (!seed) continue;
    expanded.add(seed);
    expanded.add(`best ${seed}`);
    expanded.add(`${seed} pricing`);
    expanded.add(`${seed} services`);
    expanded.add(`${seed} near me`);
    expanded.add(`how to choose ${seed}`);
    expanded.add(`${seed} comparison`);
    if (geoSuffix) {
      expanded.add(`${seed} in ${geoSuffix}`);
      expanded.add(`top ${seed} ${geoSuffix}`);
    }
    if (language.toLowerCase() === "hindi") {
      expanded.add(`${seed} price details`);
    }
  }

  return Array.from(expanded).slice(0, 40);
}

async function callConfiguredAiProvider(
  provider: AIProvider,
  prompt: string
): Promise<{ text: string; model: string | null }> {
  switch (provider.provider) {
    case "OPENAI":
      return callOpenAI(provider, prompt);
    case "ANTHROPIC":
      return callAnthropic(provider, prompt);
    case "GOOGLE_GEMINI":
      return callGemini(provider, prompt);
    case "AZURE_OPENAI":
      return callAzureOpenAI(provider, prompt);
    default:
      throw new Error(`Provider ${provider.provider} not supported`);
  }
}

function extractAiKeywordsFromText(rawText: string): string[] {
  try {
    const jsonMatch = rawText.match(/\[[\s\S]*\]/);
    if (jsonMatch) {
      const arr = JSON.parse(jsonMatch[0]) as unknown[];
      return arr
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && "keyword" in item) {
            return String((item as { keyword: unknown }).keyword ?? "");
          }
          return "";
        })
        .map((s) => clampSearchTerm(redactSearchTermPii(s)))
        .filter(Boolean);
    }
  } catch {
    // Fall back to line parsing
  }

  return rawText
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*\d.)\s]+/, "").trim())
    .map((s) => clampSearchTerm(redactSearchTermPii(s)))
    .filter((s) => s.length >= 2 && s.length <= 120);
}

async function assertClientInAgency(agencyId: string, clientId: string) {
  const client = await prisma.client.findFirst({
    where: { id: clientId, agencyId },
    select: { id: true, agencyId: true, name: true },
  });
  if (!client) {
    throw new Error("Client does not belong to authorized agency");
  }
  return client;
}

async function persistClusteredIdeas(input: {
  agencyId: string;
  clientId: string;
  batchId?: string | null;
  language: string;
  geography: string;
  ideas: ClusteredKeywordIdea[];
}) {
  const grouped = new Map<KeywordIntent, ClusteredKeywordIdea[]>();
  for (const idea of input.ideas) {
    const bucket = grouped.get(idea.intent) ?? [];
    bucket.push(idea);
    grouped.set(idea.intent, bucket);
  }

  return prisma.$transaction(async (tx) => {
    const createdClusterIds: string[] = [];

    for (const [intent, bucket] of grouped.entries()) {
      const cluster = await tx.keywordCluster.create({
        data: {
          agencyId: input.agencyId,
          clientId: input.clientId,
          batchId: input.batchId ?? null,
          name: INTENT_CLUSTER_NAMES[intent],
          intent,
          language: input.language,
          geography: input.geography,
        },
        select: { id: true },
      });
      createdClusterIds.push(cluster.id);

      await tx.keywordIdea.createMany({
        data: bucket.map((item) => ({
          clusterId: cluster.id,
          batchId: input.batchId ?? null,
          agencyId: input.agencyId,
          clientId: input.clientId,
          campaignName: item.campaignName,
          adGroupName: item.adGroupName,
          keyword: item.keyword,
          intent: item.intent,
          matchTypeSuggestion: item.matchTypeSuggestion,
          metricsSource: item.metricsSource,
          impressions: item.impressions,
          clicks: item.clicks,
          spendMicros: toNullableBigInt(item.spendMicros),
          conversions: item.conversions,
          avgMonthlySearches: item.avgMonthlySearches,
          competitionIndex: item.competitionIndex,
          lowTopOfPageBidMicros: toNullableBigInt(item.lowTopOfPageBidMicros),
          highTopOfPageBidMicros: toNullableBigInt(item.highTopOfPageBidMicros),
          isNegativeCandidate: item.isNegativeCandidate,
          negativeReason: item.negativeReason,
          status: "ACTIVE",
        })),
      });
    }

    return {
      clusterIds: createdClusterIds,
      ideaCount: input.ideas.length,
    };
  });
}

async function persistBatchAndClustersAtomically(input: {
  agencyId: string;
  clientId: string;
  adAccountLinkId?: string | null;
  sourceType: KeywordMetricsSource;
  language: string;
  geography: string;
  currency: string;
  dateStart?: Date | null;
  dateEnd?: Date | null;
  sourceFingerprint: string;
  rowCount: number;
  ideas: ClusteredKeywordIdea[];
}): Promise<{ batchId: string; clusterIds: string[]; ideaCount: number; deduplicated: boolean }> {
  const grouped = new Map<KeywordIntent, ClusteredKeywordIdea[]>();
  for (const idea of input.ideas) {
    const bucket = grouped.get(idea.intent) ?? [];
    bucket.push(idea);
    grouped.set(idea.intent, bucket);
  }

  try {
    const created = await prisma.$transaction(async (tx) => {
      const batch = await tx.keywordImportBatch.create({
        data: {
          agencyId: input.agencyId,
          clientId: input.clientId,
          adAccountLinkId: input.adAccountLinkId ?? null,
          sourceType: input.sourceType,
          language: input.language,
          geography: input.geography,
          currency: input.currency,
          dateStart: input.dateStart ?? null,
          dateEnd: input.dateEnd ?? null,
          sourceFingerprint: input.sourceFingerprint,
          rowCount: input.rowCount,
        },
        select: { id: true },
      });

      const createdClusterIds: string[] = [];
      for (const [intent, bucket] of grouped.entries()) {
        const cluster = await tx.keywordCluster.create({
          data: {
            agencyId: input.agencyId,
            clientId: input.clientId,
            batchId: batch.id,
            name: INTENT_CLUSTER_NAMES[intent],
            intent,
            language: input.language,
            geography: input.geography,
          },
          select: { id: true },
        });
        createdClusterIds.push(cluster.id);

        await tx.keywordIdea.createMany({
          data: bucket.map((item) => ({
            clusterId: cluster.id,
            batchId: batch.id,
            agencyId: input.agencyId,
            clientId: input.clientId,
            campaignName: item.campaignName,
            adGroupName: item.adGroupName,
            keyword: item.keyword,
            intent: item.intent,
            matchTypeSuggestion: item.matchTypeSuggestion,
            metricsSource: item.metricsSource,
            impressions: item.impressions,
            clicks: item.clicks,
            spendMicros: toNullableBigInt(item.spendMicros),
            conversions: item.conversions,
            avgMonthlySearches: item.avgMonthlySearches,
            competitionIndex: item.competitionIndex,
            lowTopOfPageBidMicros: toNullableBigInt(item.lowTopOfPageBidMicros),
            highTopOfPageBidMicros: toNullableBigInt(item.highTopOfPageBidMicros),
            isNegativeCandidate: item.isNegativeCandidate,
            negativeReason: item.negativeReason,
            status: "ACTIVE",
          })),
        });
      }

      return {
        batchId: batch.id,
        clusterIds: createdClusterIds,
        ideaCount: input.ideas.length,
        deduplicated: false,
      };
    });

    return created;
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code)
        : "";
    if (code === "P2002") {
      const existing = await prisma.keywordImportBatch.findUnique({
        where: {
          agencyId_clientId_sourceFingerprint: {
            agencyId: input.agencyId,
            clientId: input.clientId,
            sourceFingerprint: input.sourceFingerprint,
          },
        },
        include: {
          clusters: { select: { id: true } },
          ideas: { select: { id: true } },
        },
      });
      if (existing) {
        return {
          batchId: existing.id,
          clusterIds: existing.clusters.map((c) => c.id),
          ideaCount: existing.ideas.length,
          deduplicated: true,
        };
      }
    }
    throw err;
  }
}

export class KeywordDiscoveryService {
  static async listClusters(agencyId: string, clientId?: string) {
    if (clientId) {
      await assertClientInAgency(agencyId, clientId);
    }

    const clusters = await prisma.keywordCluster.findMany({
      where: {
        agencyId,
        ...(clientId ? { clientId } : {}),
      },
      include: {
        batch: {
          select: {
            id: true,
            sourceType: true,
            language: true,
            geography: true,
            currency: true,
            rowCount: true,
            retrievedAt: true,
          },
        },
        ideas: {
          orderBy: [{ isNegativeCandidate: "desc" }, { clicks: "desc" }, { createdAt: "desc" }],
        },
      },
      orderBy: { createdAt: "desc" },
      take: 40,
    });

    // H7: Explicitly serialize BigInt micros into JSON-safe values (decimal strings + safe numbers)
    return clusters.map((cluster) => ({
      ...cluster,
      ideas: cluster.ideas.map((idea) => ({
        ...idea,
        spendMicros: idea.spendMicros !== null ? Number(idea.spendMicros) : null,
        spendMicrosRaw: idea.spendMicros !== null ? idea.spendMicros.toString() : null,
        lowTopOfPageBidMicros:
          idea.lowTopOfPageBidMicros !== null ? Number(idea.lowTopOfPageBidMicros) : null,
        highTopOfPageBidMicros:
          idea.highTopOfPageBidMicros !== null ? Number(idea.highTopOfPageBidMicros) : null,
        conversions: idea.conversions !== null ? Number(idea.conversions) : null,
      })),
    }));
  }

  static async exportKeywordClusterCsv(clusterId: string, agencyId: string): Promise<string | null> {
    const cluster = await prisma.keywordCluster.findFirst({
      where: { id: clusterId, agencyId },
      include: {
        ideas: {
          orderBy: [{ isNegativeCandidate: "desc" }, { keyword: "asc" }],
        },
      },
    });

    if (!cluster) {
      return null;
    }

    return formatClusterCsv(cluster);
  }

  static async importSearchTermsCsv(input: {
    agencyId: string;
    clientId: string;
    userId?: string | null;
    csvInput: string | Buffer;
    language?: string;
    geography?: string;
    currency?: string;
    protectedBrandTerms?: string[];
  }) {
    await assertClientInAgency(input.agencyId, input.clientId);

    const decoded = decodeCsvInput(input.csvInput, MAX_CSV_BYTES);
    const sourceFingerprint = createHash("sha256")
      .update(decoded.trim())
      .digest("hex");

    const existingBatch = await prisma.keywordImportBatch.findUnique({
      where: {
        agencyId_clientId_sourceFingerprint: {
          agencyId: input.agencyId,
          clientId: input.clientId,
          sourceFingerprint,
        },
      },
      include: {
        clusters: { select: { id: true } },
        ideas: { select: { id: true } },
      },
    });

    if (existingBatch) {
      return {
        batchId: existingBatch.id,
        clusterIds: existingBatch.clusters.map((c) => c.id),
        ideaCount: existingBatch.ideas.length,
        deduplicated: true,
      };
    }

    const parsedRows = parseSearchTermsCsv(decoded);
    if (parsedRows.length === 0) {
      throw new Error("No valid search terms found in CSV after filtering summary rows");
    }

    const candidates: KeywordCandidateInput[] = parsedRows.map((r) => ({
      keyword: r.searchTerm,
      campaignName: r.campaignName,
      adGroupName: r.adGroupName,
      metricsSource: "SEARCH_TERM_CSV",
      impressions: r.impressions,
      clicks: r.clicks,
      spendMicros: r.spendMicros,
      conversions: r.conversions,
    }));

    const clustered = clusterAndMineKeywords(candidates, {
      protectedBrandTerms: input.protectedBrandTerms,
    });

    const language = input.language?.trim() || "English";
    const geography = input.geography?.trim() || "India";
    const currency = input.currency?.trim() || "INR";

    const persisted = await persistBatchAndClustersAtomically({
      agencyId: input.agencyId,
      clientId: input.clientId,
      sourceType: "SEARCH_TERM_CSV",
      language,
      geography,
      currency,
      sourceFingerprint,
      rowCount: parsedRows.length,
      ideas: clustered,
    });

    if (!persisted.deduplicated) {
      await AuditLogService.record({
        agencyId: input.agencyId,
        userId: input.userId ?? null,
        action: "keywords.csv_imported",
        entityType: "KeywordImportBatch",
        entityId: persisted.batchId,
        metadata: {
          clientId: input.clientId,
          rowCount: parsedRows.length,
          clusterCount: persisted.clusterIds.length,
        },
      });
    }

    return persisted;
  }

  static async importGoogleSearchTerms(input: {
    agencyId: string;
    clientId: string;
    userId?: string | null;
    adAccountLinkId: string;
    accessToken: string;
    customerId: string;
    loginCustomerId?: string;
    since?: string;
    until?: string;
    language?: string;
    geography?: string;
    currency?: string;
    protectedBrandTerms?: string[];
    fetchFn?: typeof fetch;
  }) {
    await assertClientInAgency(input.agencyId, input.clientId);

    const rows = await fetchGoogleSearchTerms(input.accessToken, input.customerId, {
      loginCustomerId: input.loginCustomerId,
      since: input.since,
      until: input.until,
      fetchFn: input.fetchFn,
    });

    // M7: Aggregate daily search_term_view rows by (campaignName, adGroupName, normalizedSearchTerm) before mining
    const aggregatedMap = new Map<
      string,
      {
        keyword: string;
        campaignName: string | null;
        adGroupName: string | null;
        impressions: number;
        clicks: number;
        spendMicros: number;
        conversions: number;
      }
    >();

    for (const r of rows) {
      if (isSummarySearchTermRow(r.searchTerm)) continue;
      const redacted = redactSearchTermPii(r.searchTerm).trim();
      if (!redacted) continue;
      const key = `${(r.campaignName ?? "").toLowerCase()}::${(r.adGroupName ?? "").toLowerCase()}::${redacted.toLowerCase()}`;
      const existingAgg = aggregatedMap.get(key);
      if (existingAgg) {
        existingAgg.impressions += r.impressions;
        existingAgg.clicks += r.clicks;
        existingAgg.spendMicros += r.costMicros;
        existingAgg.conversions += r.conversions;
      } else {
        aggregatedMap.set(key, {
          keyword: redacted,
          campaignName: r.campaignName,
          adGroupName: r.adGroupName,
          impressions: r.impressions,
          clicks: r.clicks,
          spendMicros: r.costMicros,
          conversions: r.conversions,
        });
      }
    }

    const candidates: KeywordCandidateInput[] = Array.from(aggregatedMap.values()).map((r) => ({
      keyword: r.keyword,
      campaignName: r.campaignName,
      adGroupName: r.adGroupName,
      metricsSource: "GOOGLE_SEARCH_TERM_API",
      impressions: r.impressions,
      clicks: r.clicks,
      spendMicros: r.spendMicros,
      conversions: r.conversions,
    }));

    const clustered = clusterAndMineKeywords(candidates, {
      protectedBrandTerms: input.protectedBrandTerms,
    });

    const language = input.language?.trim() || "English";
    const geography = input.geography?.trim() || "India";
    const currency = input.currency?.trim() || "INR";

    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          type: "GOOGLE_SEARCH_TERM_API",
          adAccountLinkId: input.adAccountLinkId,
          since: input.since ?? null,
          until: input.until ?? null,
          rows: clustered.map((c) => [c.keyword, c.clicks, c.spendMicros, c.conversions]),
        })
      )
      .digest("hex");

    const existing = await prisma.keywordImportBatch.findUnique({
      where: {
        agencyId_clientId_sourceFingerprint: {
          agencyId: input.agencyId,
          clientId: input.clientId,
          sourceFingerprint: fingerprint,
        },
      },
      include: {
        clusters: { select: { id: true } },
        ideas: { select: { id: true } },
      },
    });

    if (existing) {
      return {
        batchId: existing.id,
        clusterIds: existing.clusters.map((c) => c.id),
        ideaCount: existing.ideas.length,
        deduplicated: true,
      };
    }

    return persistBatchAndClustersAtomically({
      agencyId: input.agencyId,
      clientId: input.clientId,
      adAccountLinkId: input.adAccountLinkId,
      sourceType: "GOOGLE_SEARCH_TERM_API",
      language,
      geography,
      currency,
      dateStart: input.since ? new Date(`${input.since}T00:00:00.000Z`) : null,
      dateEnd: input.until ? new Date(`${input.until}T00:00:00.000Z`) : null,
      sourceFingerprint: fingerprint,
      rowCount: clustered.length,
      ideas: clustered,
    });
  }

  static async importGooglePlannerIdeas(input: {
    agencyId: string;
    clientId: string;
    adAccountLinkId: string;
    accessToken: string;
    customerId: string;
    loginCustomerId?: string;
    seedKeywords: string[];
    language?: string;
    geography?: string;
    languageId?: string;
    geoTargetIds?: string[];
    currency?: string;
    protectedBrandTerms?: string[];
    skipWaitForTests?: boolean;
    fetchFn?: typeof fetch;
  }): Promise<{
    available: boolean;
    reason: GoogleKeywordIdeasResponse["reason"];
    requestId: string | null;
    batchId: string | null;
    clusterIds: string[];
    ideaCount: number;
  }> {
    await assertClientInAgency(input.agencyId, input.clientId);

    const plannerRes = await fetchGoogleKeywordIdeas(input.accessToken, input.customerId, {
      seedKeywords: input.seedKeywords,
      languageId: input.languageId,
      geoTargetIds: input.geoTargetIds,
      loginCustomerId: input.loginCustomerId,
      skipWaitForTests: input.skipWaitForTests,
      fetchFn: input.fetchFn,
    });

    if (!plannerRes.available) {
      return {
        available: false,
        reason: plannerRes.reason,
        requestId: plannerRes.requestId,
        batchId: null,
        clusterIds: [],
        ideaCount: 0,
      };
    }

    const candidates: KeywordCandidateInput[] = plannerRes.ideas.map((idea) => ({
      keyword: idea.keyword,
      metricsSource: "GOOGLE_KEYWORD_PLANNER",
      avgMonthlySearches: idea.avgMonthlySearches,
      competitionIndex: idea.competitionIndex,
      lowTopOfPageBidMicros: idea.lowTopOfPageBidMicros,
      highTopOfPageBidMicros: idea.highTopOfPageBidMicros,
    }));

    const clustered = clusterAndMineKeywords(candidates, {
      protectedBrandTerms: input.protectedBrandTerms,
    });

    const language = input.language?.trim() || "English";
    const geography = input.geography?.trim() || "India";
    const currency = input.currency?.trim() || "INR";

    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          type: "GOOGLE_KEYWORD_PLANNER",
          adAccountLinkId: input.adAccountLinkId,
          seeds: input.seedKeywords,
          ideas: clustered.map((c) => [c.keyword, c.avgMonthlySearches]),
        })
      )
      .digest("hex");

    const existing = await prisma.keywordImportBatch.findUnique({
      where: {
        agencyId_clientId_sourceFingerprint: {
          agencyId: input.agencyId,
          clientId: input.clientId,
          sourceFingerprint: fingerprint,
        },
      },
      include: {
        clusters: { select: { id: true } },
        ideas: { select: { id: true } },
      },
    });

    if (existing) {
      return {
        available: true,
        reason: null,
        requestId: plannerRes.requestId,
        batchId: existing.id,
        clusterIds: existing.clusters.map((c) => c.id),
        ideaCount: existing.ideas.length,
      };
    }

    const persisted = await persistBatchAndClustersAtomically({
      agencyId: input.agencyId,
      clientId: input.clientId,
      adAccountLinkId: input.adAccountLinkId,
      sourceType: "GOOGLE_KEYWORD_PLANNER",
      language,
      geography,
      currency,
      sourceFingerprint: fingerprint,
      rowCount: clustered.length,
      ideas: clustered,
    });

    return {
      available: true,
      reason: null,
      requestId: plannerRes.requestId,
      batchId: persisted.batchId,
      clusterIds: persisted.clusterIds,
      ideaCount: persisted.ideaCount,
    };
  }

  /**
   * Executes AI/deterministic keyword expansion + clustering with single-owner metering.
   * Matches the signature expected by `lib/services/jobs.ts` (`KEYWORD_DISCOVERY` handler).
   */
  static async runDiscoveryJob(input: {
    agencyId: string;
    clientId: string;
    userId?: string | null;
    seedKeywords: string[];
    language?: string;
    geography?: string;
    reservationId?: string;
    protectedBrandTerms?: string[];
  }): Promise<{ clusterIds: string[]; ideaCount: number; cacheHit: boolean }> {
    await assertClientInAgency(input.agencyId, input.clientId);

    const language = input.language?.trim() || "English";
    const geography = input.geography?.trim() || "India";
    const normalizedSeeds = Array.from(
      new Set(
        input.seedKeywords
          .map((s) => clampSearchTerm(redactSearchTermPii(s)))
          .filter(Boolean)
      )
    ).slice(0, 20);

    if (normalizedSeeds.length === 0) {
      throw new Error("At least one seed keyword is required for discovery");
    }

    const protectedBrandTerms = (input.protectedBrandTerms ?? []).map((t) => t.trim()).filter(Boolean);

    const cached = await runWithResponseCache<{ keywords: string[] }>({
      agencyId: input.agencyId,
      clientId: input.clientId,
      userId: input.userId ?? null,
      workflowType: "keyword_discovery",
      reservationId: input.reservationId,
      cacheInput: {
        seedKeywords: normalizedSeeds,
        language,
        geography,
      },
      compute: async () => {
        const agency = await prisma.agency.findUnique({
          where: { id: input.agencyId },
          select: { aiEnabled: true },
        });
        const providers =
          agency?.aiEnabled !== false
            ? await prisma.aIProvider.findMany({
                where: { isEnabled: true },
                orderBy: [{ priority: "asc" }],
              })
            : [];

        const deterministic = expandSeedsDeterministically(normalizedSeeds, language, geography);
        let providerUsed: string | null = "deterministic";
        let modelUsed: string | null = null;
        let combined = deterministic;

        if (providers.length > 0) {
          const budget = WORKFLOW_BUDGETS.keyword_discovery;
          const prompt = enforcePromptBudget(
            `Generate up to 20 high-relevance Google Search keyword ideas (no search volume or bid estimates) in ${language} for ${geography} based on these seed keywords: ${normalizedSeeds.join(", ")}. Return a JSON array of keyword strings only.`,
            budget.maxPromptChars
          );

          for (const provider of providers) {
            try {
              const aiResult = await callConfiguredAiProvider(provider, prompt);
              const extracted = extractAiKeywordsFromText(aiResult.text);
              if (extracted.length > 0) {
                combined = Array.from(new Set([...normalizedSeeds, ...extracted, ...deterministic])).slice(0, 40);
                providerUsed = provider.provider;
                modelUsed = aiResult.model;
                break;
              }
            } catch {
              // Fall through to next provider or deterministic seed expansion
            }
          }
        }

        return {
          data: { keywords: combined },
          provider: providerUsed,
          model: modelUsed,
          inputTokens: Math.ceil(normalizedSeeds.join(" ").length / 4),
          outputTokens: Math.ceil(combined.join(" ").length / 4),
          externalApiCalls: providerUsed && providerUsed !== "deterministic" ? 1 : 0,
        };
      },
    });

    const candidates: KeywordCandidateInput[] = cached.data.keywords.map((kw) => ({
      keyword: kw,
      metricsSource: "AI_EXPANSION",
      // Strict provenance: AI_EXPANSION never invents volume, competition, bids, or campaign metrics
      impressions: null,
      clicks: null,
      spendMicros: null,
      conversions: null,
      avgMonthlySearches: null,
      competitionIndex: null,
      lowTopOfPageBidMicros: null,
      highTopOfPageBidMicros: null,
    }));

    const clustered = clusterAndMineKeywords(candidates, {
      protectedBrandTerms,
    });

    const persisted = await persistClusteredIdeas({
      agencyId: input.agencyId,
      clientId: input.clientId,
      batchId: null,
      language,
      geography,
      ideas: clustered,
    });

    return {
      clusterIds: persisted.clusterIds,
      ideaCount: persisted.ideaCount,
      cacheHit: cached.cacheHit,
    };
  }

  static async updateIdeaStatus(input: {
    ideaId: string;
    agencyId: string;
    userId?: string | null;
    status: KeywordIdeaStatus;
  }) {
    const existing = await prisma.keywordIdea.findFirst({
      where: { id: input.ideaId, agencyId: input.agencyId },
    });
    if (!existing) {
      return null;
    }

    const updated = await prisma.keywordIdea.update({
      where: { id: existing.id },
      data: { status: input.status },
    });

    await AuditLogService.record({
      agencyId: input.agencyId,
      userId: input.userId ?? null,
      action: `keywords.idea_${input.status.toLowerCase()}`,
      entityType: "KeywordIdea",
      entityId: updated.id,
    });

    return updated;
  }
}
