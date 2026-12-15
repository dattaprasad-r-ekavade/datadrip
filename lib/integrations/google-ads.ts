import { env } from "@/lib/env";
import { ProviderApiError, sanitizeProviderDiagnostic } from "@/lib/integrations/errors";
import { acquireProviderRateSlot, type RateSlotResult } from "@/lib/security/provider-rate-slot";

const GOOGLE_AUTH_BASE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const getGoogleAdsBase = () => `https://googleads.googleapis.com/${env.GOOGLE_ADS_API_VERSION}`;

const requireEnv = (value: string | undefined, name: string) => {
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
};

const buildGoogleAdsHeaders = (
  accessToken: string,
  options?: { loginCustomerId?: string; contentType?: string }
): Record<string, string> => {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  if (env.GOOGLE_ADS_DEVELOPER_TOKEN) {
    headers["developer-token"] = env.GOOGLE_ADS_DEVELOPER_TOKEN;
  }
  if (options?.loginCustomerId) {
    headers["login-customer-id"] = options.loginCustomerId.replace(/-/g, "");
  }
  if (options?.contentType) {
    headers["Content-Type"] = options.contentType;
  }
  return headers;
};

export const buildGoogleAuthUrl = (state: string) => {
  const googleClientId = requireEnv(env.GOOGLE_CLIENT_ID, "GOOGLE_CLIENT_ID");
  const googleRedirectUri = requireEnv(env.GOOGLE_REDIRECT_URI, "GOOGLE_REDIRECT_URI");
  const url = new URL(GOOGLE_AUTH_BASE);
  url.searchParams.set("client_id", googleClientId);
  url.searchParams.set("redirect_uri", googleRedirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "https://www.googleapis.com/auth/adwords");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
};

export interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  token_type: string;
  scope?: string;
}

const parseGoogleErrorSummary = (status: number, rawBody: string): string => {
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: string | { message?: string; status?: string };
      error_description?: string;
    };
    if (typeof parsed.error === "string") {
      return parsed.error_description ? `${parsed.error} (${parsed.error_description})` : parsed.error;
    }
    if (parsed.error && typeof parsed.error === "object") {
      return parsed.error.status || parsed.error.message || `HTTP ${status}`;
    }
  } catch {
    // non-JSON upstream body
  }
  return `HTTP ${status}`;
};

export const exchangeGoogleCode = async (code: string) => {
  const googleClientId = requireEnv(env.GOOGLE_CLIENT_ID, "GOOGLE_CLIENT_ID");
  const googleClientSecret = requireEnv(env.GOOGLE_CLIENT_SECRET, "GOOGLE_CLIENT_SECRET");
  const googleRedirectUri = requireEnv(env.GOOGLE_REDIRECT_URI, "GOOGLE_REDIRECT_URI");
  const body = new URLSearchParams({
    code,
    client_id: googleClientId,
    client_secret: googleClientSecret,
    redirect_uri: googleRedirectUri,
    grant_type: "authorization_code",
  });

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new ProviderApiError(
      `Google token exchange failed (${parseGoogleErrorSummary(response.status, text)})`,
      response.status
    );
  }

  return response.json() as Promise<GoogleTokenResponse>;
};

export const refreshGoogleToken = async (refreshToken: string) => {
  const googleClientId = requireEnv(env.GOOGLE_CLIENT_ID, "GOOGLE_CLIENT_ID");
  const googleClientSecret = requireEnv(env.GOOGLE_CLIENT_SECRET, "GOOGLE_CLIENT_SECRET");
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: googleClientId,
    client_secret: googleClientSecret,
    grant_type: "refresh_token",
  });

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    const isRevoked = text.includes("invalid_grant") || response.status === 401;
    throw new ProviderApiError(
      `Google token refresh failed (${parseGoogleErrorSummary(response.status, text)})`,
      response.status,
      isRevoked ? "AUTH_REQUIRED" : undefined
    );
  }

  return response.json() as Promise<GoogleTokenResponse>;
};

export interface DiscoveredGoogleAccount {
  externalAccountId: string;
  loginCustomerId: string | null;
  accountName: string;
  currency: string | null;
  timezone: string | null;
  isManager: boolean;
}

export const listAccessibleGoogleAccounts = async (
  accessToken: string
): Promise<DiscoveredGoogleAccount[]> => {
  const response = await fetch(`${getGoogleAdsBase()}/customers:listAccessibleCustomers`, {
    headers: buildGoogleAdsHeaders(accessToken),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new ProviderApiError(
      `Google Ads customer fetch failed (${parseGoogleErrorSummary(response.status, text)})`,
      response.status
    );
  }

  const data = (await response.json()) as {
    resourceNames?: string[];
  };

  const rootIds = (data.resourceNames ?? [])
    .map((rn) => rn.split("/")[1])
    .filter((id): id is string => Boolean(id));

  const discovered = new Map<string, DiscoveredGoogleAccount>();

  const hierarchyQuery = `
    SELECT
      customer_client.id,
      customer_client.descriptive_name,
      customer_client.currency_code,
      customer_client.time_zone,
      customer_client.manager,
      customer_client.level
    FROM customer_client
    WHERE customer_client.status = 'ENABLED'
  `;

  for (const rootId of rootIds) {
    try {
      const subRes = await fetch(
        `${getGoogleAdsBase()}/customers/${rootId}/googleAds:searchStream`,
        {
          method: "POST",
          headers: buildGoogleAdsHeaders(accessToken, {
            loginCustomerId: rootId,
            contentType: "application/json",
          }),
          body: JSON.stringify({ query: hierarchyQuery }),
        }
      );

      if (!subRes.ok) {
        // Fallback to direct entry if customer_client query is not permitted
        if (!discovered.has(rootId)) {
          discovered.set(rootId, {
            externalAccountId: rootId,
            loginCustomerId: null,
            accountName: `Google Ads ${rootId}`,
            currency: null,
            timezone: null,
            isManager: false,
          });
        }
        continue;
      }

      const streams = (await subRes.json()) as Array<{
        results?: Array<{
          customerClient?: {
            id?: string | number;
            descriptiveName?: string;
            currencyCode?: string;
            timeZone?: string;
            manager?: boolean;
            level?: string | number;
          };
          customer_client?: {
            id?: string | number;
            descriptive_name?: string;
            currency_code?: string;
            time_zone?: string;
            manager?: boolean;
            level?: string | number;
          };
        }>;
      }>;

      for (const stream of streams ?? []) {
        for (const result of stream.results ?? []) {
          const cc = result.customerClient ?? result.customer_client;
          const id = String(cc?.id ?? "");
          if (!id) continue;
          const isManager = Boolean(cc?.manager);
          const name =
            (cc && "descriptiveName" in cc ? cc.descriptiveName : undefined) ??
            (cc && "descriptive_name" in cc ? cc.descriptive_name : undefined) ??
            `Google Ads ${id}`;
          const currency =
            (cc && "currencyCode" in cc ? cc.currencyCode : undefined) ??
            (cc && "currency_code" in cc ? cc.currency_code : undefined) ??
            null;
          const timezone =
            (cc && "timeZone" in cc ? cc.timeZone : undefined) ??
            (cc && "time_zone" in cc ? cc.time_zone : undefined) ??
            null;

          if (!isManager) {
            discovered.set(id, {
              externalAccountId: id,
              loginCustomerId: id === rootId ? null : rootId,
              accountName: name,
              currency,
              timezone,
              isManager: false,
            });
          }
        }
      }
    } catch {
      if (!discovered.has(rootId)) {
        discovered.set(rootId, {
          externalAccountId: rootId,
          loginCustomerId: null,
          accountName: `Google Ads ${rootId}`,
          currency: null,
          timezone: null,
          isManager: false,
        });
      }
    }
  }

  return Array.from(discovered.values());
};

export const fetchAccessibleCustomerId = async (accessToken: string) => {
  const response = await fetch(`${getGoogleAdsBase()}/customers:listAccessibleCustomers`, {
    headers: buildGoogleAdsHeaders(accessToken),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new ProviderApiError(
      `Google Ads customer fetch failed (${parseGoogleErrorSummary(response.status, text)})`,
      response.status
    );
  }

  const data = (await response.json()) as {
    resourceNames?: string[];
  };

  const customer = data.resourceNames?.[0];
  return customer ? customer.split("/")[1] : null;
};

export interface GoogleCampaignMetricRow {
  campaignId: string;
  campaignName?: string;
  date: Date;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number | null;
}

export const fetchGoogleCampaignMetrics = async (
  accessToken: string,
  customerId: string,
  options?: { loginCustomerId?: string; since?: string; until?: string }
) => {
  const dateFilter =
    options?.since && options?.until
      ? `segments.date BETWEEN '${options.since}' AND '${options.until}'`
      : "segments.date DURING LAST_7_DAYS";

  const query = `
    SELECT
      campaign.id,
      campaign.name,
      segments.date,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value
    FROM campaign
    WHERE ${dateFilter}
  `;

  const response = await fetch(
    `${getGoogleAdsBase()}/customers/${customerId.replace(/-/g, "")}/googleAds:searchStream`,
    {
      method: "POST",
      headers: buildGoogleAdsHeaders(accessToken, {
        loginCustomerId: options?.loginCustomerId,
        contentType: "application/json",
      }),
      body: JSON.stringify({ query }),
    }
  );

  if (!response.ok) {
    const text = await response.text();
    throw new ProviderApiError(
      `Google Ads metrics fetch failed (${parseGoogleErrorSummary(response.status, text)})`,
      response.status
    );
  }

  const data = (await response.json()) as Array<{
    results?: Array<{
      campaign?: { id?: string | number; name?: string };
      segments?: { date?: string };
      metrics?: {
        impressions?: string | number;
        clicks?: string | number;
        costMicros?: string | number;
        cost_micros?: string | number;
        conversions?: string | number;
        conversionsValue?: string | number;
        conversions_value?: string | number;
      };
    }>;
  }>;

  const rows: GoogleCampaignMetricRow[] = [];
  for (const stream of data ?? []) {
    for (const result of stream.results ?? []) {
      const metrics = result.metrics ?? {};
      const rawValue = metrics.conversionsValue ?? metrics.conversions_value;
      const conversionValue =
        rawValue !== undefined && rawValue !== null && rawValue !== ""
          ? Number(rawValue)
          : null;

      rows.push({
        campaignId: String(result.campaign?.id ?? ""),
        campaignName: result.campaign?.name,
        date: new Date(result.segments?.date ?? new Date().toISOString()),
        spend: Number(metrics.costMicros ?? metrics.cost_micros ?? 0) / 1_000_000,
        impressions: Number(metrics.impressions ?? 0),
        clicks: Number(metrics.clicks ?? 0),
        conversions: Number(metrics.conversions ?? 0),
        conversionValue:
          conversionValue !== null && Number.isFinite(conversionValue) ? conversionValue : null,
      });
    }
  }

  return rows.filter((row) => row.campaignId);
};

export interface GoogleSearchTermRow {
  campaignName: string | null;
  adGroupName: string | null;
  searchTerm: string;
  date: string | null;
  impressions: number;
  clicks: number;
  costMicros: number;
  conversions: number;
}

export interface GoogleKeywordIdeaRow {
  keyword: string;
  avgMonthlySearches: number | null;
  competition: string | null;
  competitionIndex: number | null;
  lowTopOfPageBidMicros: number | null;
  highTopOfPageBidMicros: number | null;
}

export interface GoogleKeywordIdeasResponse {
  available: boolean;
  reason: "PLANNING_UNAVAILABLE_USE_CSV" | null;
  requestId: string | null;
  ideas: GoogleKeywordIdeaRow[];
  slot?: RateSlotResult;
}

interface GoogleAdsErrorDetail {
  errors?: Array<{
    errorCode?: Record<string, string>;
    message?: string;
  }>;
  requestId?: string;
}

interface GoogleAdsErrorPayload {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: GoogleAdsErrorDetail[];
  };
}

function parseGoogleAdsFailure(
  status: number,
  rawBody: string,
  headerRequestId: string | null
): {
  status: number;
  apiStatus: string | null;
  message: string;
  requestId: string | null;
  errorCodes: string[];
  isPlanningUnavailable: boolean;
} {
  let apiStatus: string | null = null;
  let message = parseGoogleErrorSummary(status, rawBody);
  let requestId = headerRequestId ? sanitizeProviderDiagnostic(headerRequestId, 80) : null;
  const errorCodes: string[] = [];

  try {
    const parsed = JSON.parse(rawBody) as GoogleAdsErrorPayload;
    if (parsed.error && typeof parsed.error === "object") {
      apiStatus = parsed.error.status ?? null;
      if (parsed.error.message) {
        message = parsed.error.message;
      }
      for (const detail of parsed.error.details ?? []) {
        if (!requestId && detail.requestId) {
          requestId = sanitizeProviderDiagnostic(detail.requestId, 80);
        }
        for (const err of detail.errors ?? []) {
          if (err.errorCode) {
            for (const codeVal of Object.values(err.errorCode)) {
              if (typeof codeVal === "string" && codeVal) {
                errorCodes.push(codeVal);
              }
            }
          }
          if (err.message) {
            message = `${message}; ${err.message}`;
          }
        }
      }
    }
  } catch {
    // Non-JSON upstream error body
  }

  const normalizedCodes = errorCodes.map((c) => c.toUpperCase());
  const isPlanningUnavailable =
    normalizedCodes.includes("DEVELOPER_TOKEN_NOT_APPROVED") ||
    normalizedCodes.includes("ACTION_NOT_PERMITTED") ||
    normalizedCodes.includes("DEVELOPER_TOKEN_PROHIBITED") ||
    /DEVELOPER_TOKEN_NOT_APPROVED|ACTION_NOT_PERMITTED|only approved for use with test accounts|explorer/i.test(
      `${message} ${rawBody}`
    );

  return {
    status,
    apiStatus,
    message: sanitizeProviderDiagnostic(
      requestId ? `${message} [request-id: ${requestId}]` : message
    ),
    requestId,
    errorCodes,
    isPlanningUnavailable,
  };
}

export const fetchGoogleSearchTerms = async (
  accessToken: string,
  customerId: string,
  options?: {
    loginCustomerId?: string;
    since?: string;
    until?: string;
    fetchFn?: typeof fetch;
  }
): Promise<GoogleSearchTermRow[]> => {
  const cleanCustomerId = customerId.replace(/-/g, "");
  const cleanLoginCustomerId = options?.loginCustomerId?.replace(/-/g, "");
  const dateFilter =
    options?.since && options?.until
      ? `segments.date BETWEEN '${options.since}' AND '${options.until}'`
      : "segments.date DURING LAST_30_DAYS";

  const query = `
    SELECT
      campaign.name,
      ad_group.name,
      search_term_view.search_term,
      segments.date,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.conversions
    FROM search_term_view
    WHERE ${dateFilter}
      AND metrics.impressions > 0
  `;

  const fetchImpl = options?.fetchFn ?? fetch;
  const response = await fetchImpl(
    `${getGoogleAdsBase()}/customers/${cleanCustomerId}/googleAds:searchStream`,
    {
      method: "POST",
      headers: buildGoogleAdsHeaders(accessToken, {
        loginCustomerId: cleanLoginCustomerId,
        contentType: "application/json",
      }),
      body: JSON.stringify({ query }),
    }
  );

  if (!response.ok) {
    const text = await response.text();
    const parsed = parseGoogleAdsFailure(
      response.status,
      text,
      response.headers.get("request-id")
    );
    throw new ProviderApiError(
      `Google Ads search terms fetch failed (${parsed.message})`,
      response.status
    );
  }

  const data = (await response.json()) as Array<{
    results?: Array<{
      campaign?: { name?: string };
      adGroup?: { name?: string };
      ad_group?: { name?: string };
      searchTermView?: { searchTerm?: string };
      search_term_view?: { search_term?: string };
      segments?: { date?: string };
      metrics?: {
        impressions?: string | number;
        clicks?: string | number;
        costMicros?: string | number;
        cost_micros?: string | number;
        conversions?: string | number;
      };
    }>;
  }>;

  const rows: GoogleSearchTermRow[] = [];
  for (const stream of data ?? []) {
    for (const result of stream.results ?? []) {
      const searchTerm =
        result.searchTermView?.searchTerm ?? result.search_term_view?.search_term ?? "";
      if (!searchTerm.trim()) continue;
      const metrics = result.metrics ?? {};
      rows.push({
        campaignName: result.campaign?.name ?? null,
        adGroupName: result.adGroup?.name ?? result.ad_group?.name ?? null,
        searchTerm: searchTerm.trim(),
        date: result.segments?.date ?? null,
        impressions: Number(metrics.impressions ?? 0),
        clicks: Number(metrics.clicks ?? 0),
        costMicros: Number(metrics.costMicros ?? metrics.cost_micros ?? 0),
        conversions: Number(metrics.conversions ?? 0),
      });
    }
  }

  return rows;
};

export const fetchGoogleKeywordIdeas = async (
  accessToken: string,
  customerId: string,
  options: {
    seedKeywords: string[];
    languageId?: string;
    geoTargetIds?: string[];
    loginCustomerId?: string;
    dailyLimit?: number;
    skipWaitForTests?: boolean;
    fetchFn?: typeof fetch;
  }
): Promise<GoogleKeywordIdeasResponse> => {
  const cleanCustomerId = customerId.replace(/-/g, "");
  const cleanLoginCustomerId = options.loginCustomerId?.replace(/-/g, "");
  const cleanSeeds = options.seedKeywords.map((k) => k.trim()).filter(Boolean).slice(0, 20);

  if (cleanSeeds.length === 0) {
    throw new ProviderApiError("At least one seed keyword is required", 400, "BAD_REQUEST");
  }

  const slot = await acquireProviderRateSlot({
    slotKey: `google_planner:${cleanCustomerId}`,
    minIntervalMs: 1000,
    dailyLimit: options.dailyLimit ?? 15000,
  });

  if (!slot.allowed) {
    throw new ProviderApiError(
      slot.reason ?? "Daily Google Keyword Planner quota exhausted",
      429,
      "RATE_LIMITED"
    );
  }

  if (slot.waitMs > 0 && !options.skipWaitForTests) {
    await new Promise((resolve) => setTimeout(resolve, slot.waitMs));
  }

  const rawLanguageId = (options.languageId ?? "1000").replace(/^languageConstants\//, "");
  const geoTargetConstants = (options.geoTargetIds ?? [])
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) =>
      id.startsWith("geoTargetConstants/") ? id : `geoTargetConstants/${id}`
    );

  const requestBody: Record<string, unknown> = {
    keywordSeed: { keywords: cleanSeeds },
    language: `languageConstants/${rawLanguageId}`,
    keywordPlanNetwork: "GOOGLE_SEARCH",
  };
  if (geoTargetConstants.length > 0) {
    requestBody.geoTargetConstants = geoTargetConstants;
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const response = await fetchImpl(
    `${getGoogleAdsBase()}/customers/${cleanCustomerId}:generateKeywordIdeas`,
    {
      method: "POST",
      headers: buildGoogleAdsHeaders(accessToken, {
        loginCustomerId: cleanLoginCustomerId,
        contentType: "application/json",
      }),
      body: JSON.stringify(requestBody),
    }
  );

  const headerRequestId = response.headers.get("request-id");

  if (!response.ok) {
    const text = await response.text();
    const parsed = parseGoogleAdsFailure(response.status, text, headerRequestId);

    if (parsed.isPlanningUnavailable) {
      return {
        available: false,
        reason: "PLANNING_UNAVAILABLE_USE_CSV",
        requestId: parsed.requestId,
        ideas: [],
        slot,
      };
    }

    if (response.status === 401) {
      throw new ProviderApiError(
        `Google Keyword Planner auth required (${parsed.message})`,
        401,
        "AUTH_REQUIRED"
      );
    }
    if (response.status === 403) {
      throw new ProviderApiError(
        `Google Keyword Planner permission denied (${parsed.message})`,
        403,
        "ACCESS_DENIED"
      );
    }
    if (response.status === 429) {
      throw new ProviderApiError(
        `Google Keyword Planner quota exhausted (${parsed.message})`,
        429,
        "RATE_LIMITED"
      );
    }

    throw new ProviderApiError(
      `Google Keyword Planner request failed (${parsed.message})`,
      response.status
    );
  }

  const payload = (await response.json()) as {
    results?: Array<{
      text?: string;
      keywordIdeaMetrics?: {
        avgMonthlySearches?: string | number;
        competition?: string;
        competitionIndex?: string | number;
        lowTopOfPageBidMicros?: string | number;
        highTopOfPageBidMicros?: string | number;
      };
      keyword_idea_metrics?: {
        avg_monthly_searches?: string | number;
        competition?: string;
        competition_index?: string | number;
        low_top_of_page_bid_micros?: string | number;
        high_top_of_page_bid_micros?: string | number;
      };
    }>;
  };

  const toNullableInt = (val: unknown): number | null => {
    if (val === undefined || val === null || val === "") return null;
    const n = Number(val);
    return Number.isFinite(n) ? Math.round(n) : null;
  };

  const ideas: GoogleKeywordIdeaRow[] = [];
  for (const item of payload.results ?? []) {
    const keyword = item.text?.trim();
    if (!keyword) continue;
    const m = item.keywordIdeaMetrics;
    const ms = item.keyword_idea_metrics;
    ideas.push({
      keyword,
      avgMonthlySearches: toNullableInt(m?.avgMonthlySearches ?? ms?.avg_monthly_searches),
      competition: m?.competition ?? ms?.competition ?? null,
      competitionIndex: toNullableInt(m?.competitionIndex ?? ms?.competition_index),
      lowTopOfPageBidMicros: toNullableInt(
        m?.lowTopOfPageBidMicros ?? ms?.low_top_of_page_bid_micros
      ),
      highTopOfPageBidMicros: toNullableInt(
        m?.highTopOfPageBidMicros ?? ms?.high_top_of_page_bid_micros
      ),
    });
  }

  return {
    available: true,
    reason: null,
    requestId: headerRequestId ? sanitizeProviderDiagnostic(headerRequestId, 80) : null,
    ideas,
    slot,
  };
};
