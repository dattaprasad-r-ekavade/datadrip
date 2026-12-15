import { env } from "@/lib/env";
import { ProviderApiError } from "@/lib/integrations/errors";

const getMetaGraphBase = () => `https://graph.facebook.com/${env.META_API_VERSION}`;
const getMetaOAuthBase = () => `https://www.facebook.com/${env.META_API_VERSION}/dialog/oauth`;

const requireEnv = (value: string | undefined, name: string) => {
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
};

export const DEFAULT_META_CONVERSION_GROUPS: ReadonlyArray<readonly string[]> = [
  ["lead", "offsite_conversion.fb_pixel_lead"],
  ["purchase", "offsite_conversion.fb_pixel_purchase"],
];

export const parseMetaConversionActionTypes = (
  configured: string | null | undefined
): string[] | undefined => {
  if (!configured) {
    return undefined;
  }
  const parsed = configured
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : undefined;
};

interface MetaActionEntry {
  action_type: string;
  value: string;
}

const deduplicateConfiguredActionTypes = (configuredActionTypes: string[]): string[] => {
  const unique = Array.from(new Set(configuredActionTypes.map((t) => t.trim()).filter(Boolean)));
  const seenGroups = new Set<number>();
  const result: string[] = [];

  for (const actionType of unique) {
    const groupIndex = DEFAULT_META_CONVERSION_GROUPS.findIndex((group) =>
      group.includes(actionType)
    );
    if (groupIndex !== -1) {
      if (seenGroups.has(groupIndex)) {
        continue;
      }
      seenGroups.add(groupIndex);
    }
    result.push(actionType);
  }
  return result;
};

export const extractMetaConversions = (
  actions: MetaActionEntry[] | undefined,
  configuredActionTypes?: string[]
): number => {
  if (!actions || actions.length === 0) {
    return 0;
  }

  const byType = new Map<string, number>();
  for (const action of actions) {
    const val = Number(action.value ?? 0);
    if (Number.isFinite(val)) {
      byType.set(action.action_type, (byType.get(action.action_type) ?? 0) + val);
    }
  }

  if (configuredActionTypes && configuredActionTypes.length > 0) {
    const deduped = deduplicateConfiguredActionTypes(configuredActionTypes);
    return deduped.reduce((sum, type) => sum + (byType.get(type) ?? 0), 0);
  }

  let total = 0;
  for (const group of DEFAULT_META_CONVERSION_GROUPS) {
    for (const candidate of group) {
      if (byType.has(candidate)) {
        total += byType.get(candidate) ?? 0;
        break;
      }
    }
  }
  return total;
};

export const extractMetaConversionValue = (
  actionValues: MetaActionEntry[] | undefined,
  configuredActionTypes?: string[]
): number | null => {
  if (!actionValues || actionValues.length === 0) {
    return null;
  }

  const byType = new Map<string, number>();
  for (const entry of actionValues) {
    const val = Number(entry.value ?? 0);
    if (Number.isFinite(val)) {
      byType.set(entry.action_type, (byType.get(entry.action_type) ?? 0) + val);
    }
  }

  if (configuredActionTypes && configuredActionTypes.length > 0) {
    const deduped = deduplicateConfiguredActionTypes(configuredActionTypes);
    let matched = false;
    let total = 0;
    for (const type of deduped) {
      if (byType.has(type)) {
        matched = true;
        total += byType.get(type) ?? 0;
      }
    }
    return matched ? total : null;
  }

  let matched = false;
  let total = 0;
  for (const group of DEFAULT_META_CONVERSION_GROUPS) {
    for (const candidate of group) {
      if (byType.has(candidate)) {
        matched = true;
        total += byType.get(candidate) ?? 0;
        break;
      }
    }
  }
  return matched ? total : null;
};

export const buildMetaAuthUrl = (state: string) => {
  const metaAppId = requireEnv(env.META_APP_ID, "META_APP_ID");
  const metaRedirectUri = requireEnv(env.META_REDIRECT_URI, "META_REDIRECT_URI");
  const url = new URL(getMetaOAuthBase());
  url.searchParams.set("client_id", metaAppId);
  url.searchParams.set("redirect_uri", metaRedirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", env.META_SCOPES);
  return url.toString();
};

export const exchangeMetaCode = async (code: string) => {
  const metaAppId = requireEnv(env.META_APP_ID, "META_APP_ID");
  const metaRedirectUri = requireEnv(env.META_REDIRECT_URI, "META_REDIRECT_URI");
  const metaAppSecret = requireEnv(env.META_APP_SECRET, "META_APP_SECRET");
  const url = new URL(`${getMetaGraphBase()}/oauth/access_token`);
  url.searchParams.set("client_id", metaAppId);
  url.searchParams.set("redirect_uri", metaRedirectUri);
  url.searchParams.set("client_secret", metaAppSecret);
  url.searchParams.set("code", code);

  const response = await fetch(url.toString());
  if (!response.ok) {
    throw new ProviderApiError(
      `Meta token exchange failed (HTTP ${response.status})`,
      response.status
    );
  }

  return response.json() as Promise<{ access_token: string; expires_in?: number }>;
};

export const exchangeForLongLivedToken = async (accessToken: string) => {
  const metaAppId = requireEnv(env.META_APP_ID, "META_APP_ID");
  const metaAppSecret = requireEnv(env.META_APP_SECRET, "META_APP_SECRET");
  const url = new URL(`${getMetaGraphBase()}/oauth/access_token`);
  url.searchParams.set("grant_type", "fb_exchange_token");
  url.searchParams.set("client_id", metaAppId);
  url.searchParams.set("client_secret", metaAppSecret);
  url.searchParams.set("fb_exchange_token", accessToken);

  const response = await fetch(url.toString());
  if (!response.ok) {
    throw new ProviderApiError(
      `Meta long-lived token exchange failed (HTTP ${response.status})`,
      response.status
    );
  }

  return response.json() as Promise<{ access_token: string; expires_in?: number }>;
};

export interface MetaTokenInspection {
  isValid: boolean;
  userId: string | null;
  scopes: string[];
  expiresAt: Date | null;
  dataAccessExpiresAt: Date | null;
}

export const inspectMetaToken = async (accessToken: string): Promise<MetaTokenInspection> => {
  const metaAppId = requireEnv(env.META_APP_ID, "META_APP_ID");
  const metaAppSecret = requireEnv(env.META_APP_SECRET, "META_APP_SECRET");
  const url = new URL(`${getMetaGraphBase()}/debug_token`);
  url.searchParams.set("input_token", accessToken);
  url.searchParams.set("access_token", `${metaAppId}|${metaAppSecret}`);

  const response = await fetch(url.toString());
  if (!response.ok) {
    throw new ProviderApiError(
      `Meta token inspection failed (HTTP ${response.status})`,
      response.status
    );
  }

  const body = (await response.json()) as {
    data?: {
      is_valid?: boolean;
      user_id?: string;
      scopes?: string[];
      expires_at?: number;
      data_access_expires_at?: number;
    };
  };

  const info = body.data;
  const parseUnix = (value: number | undefined): Date | null =>
    typeof value === "number" && value > 0 ? new Date(value * 1000) : null;

  return {
    isValid: Boolean(info?.is_valid),
    userId: info?.user_id ?? null,
    scopes: Array.isArray(info?.scopes) ? info.scopes : [],
    expiresAt: parseUnix(info?.expires_at),
    dataAccessExpiresAt: parseUnix(info?.data_access_expires_at),
  };
};

export interface DiscoveredMetaAccount {
  externalAccountId: string;
  accountName: string;
  currency: string | null;
  timezone: string | null;
}

export const listAccessibleMetaAccounts = async (
  accessToken: string,
  maxPages = 20
): Promise<DiscoveredMetaAccount[]> => {
  const initialUrl = new URL(`${getMetaGraphBase()}/me/adaccounts`);
  initialUrl.searchParams.set("fields", "account_id,name,currency,timezone_name");

  const accounts: DiscoveredMetaAccount[] = [];
  let nextUrl: string | undefined = initialUrl.toString();
  let pageCount = 0;

  while (nextUrl && pageCount < maxPages) {
    pageCount += 1;
    const response = await fetch(nextUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      throw new ProviderApiError(
        `Meta ad accounts fetch failed (HTTP ${response.status})`,
        response.status
      );
    }

    const page = (await response.json()) as {
      data?: Array<{
        account_id: string;
        name?: string;
        currency?: string;
        timezone_name?: string;
      }>;
      paging?: {
        next?: string;
        cursors?: { after?: string };
      };
    };

    for (const acc of page.data ?? []) {
      if (!acc.account_id) continue;
      accounts.push({
        externalAccountId: acc.account_id,
        accountName: acc.name || `Meta Account ${acc.account_id}`,
        currency: acc.currency ?? null,
        timezone: acc.timezone_name ?? null,
      });
    }

    if (page.paging?.next) {
      nextUrl = page.paging.next;
    } else if (page.paging?.cursors?.after && (page.data?.length ?? 0) > 0) {
      const cursorUrl = new URL(initialUrl.toString());
      cursorUrl.searchParams.set("after", page.paging.cursors.after);
      nextUrl = cursorUrl.toString();
    } else {
      nextUrl = undefined;
    }
  }

  return accounts;
};

export const fetchMetaAdAccountId = async (accessToken: string) => {
  const accounts = await listAccessibleMetaAccounts(accessToken, 1);
  return accounts[0]?.externalAccountId ?? null;
};

export interface MetaInsightRow {
  campaignId: string;
  campaignName?: string;
  date: Date;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number | null;
}

export interface FetchMetaInsightsOptions {
  conversionActionTypes?: string[];
  since?: string;
  until?: string;
  maxPages?: number;
}

interface MetaInsightsPage {
  data?: Array<{
    campaign_id: string;
    campaign_name?: string;
    spend?: string;
    impressions?: string;
    clicks?: string;
    actions?: MetaActionEntry[];
    action_values?: MetaActionEntry[];
    date_start: string;
  }>;
  paging?: {
    next?: string;
    cursors?: {
      after?: string;
    };
  };
}

export const fetchMetaInsights = async (
  accessToken: string,
  accountId: string,
  options?: FetchMetaInsightsOptions
): Promise<MetaInsightRow[]> => {
  const normalizedAccountId = accountId.replace(/^act_/, "");
  const initialUrl = new URL(`${getMetaGraphBase()}/act_${normalizedAccountId}/insights`);
  initialUrl.searchParams.set("level", "campaign");
  initialUrl.searchParams.set(
    "fields",
    "campaign_id,campaign_name,spend,impressions,clicks,actions,action_values,date_start"
  );
  initialUrl.searchParams.set("time_increment", "1");
  if (options?.since && options?.until) {
    initialUrl.searchParams.set(
      "time_range",
      JSON.stringify({ since: options.since, until: options.until })
    );
  } else {
    initialUrl.searchParams.set("date_preset", "last_7d");
  }

  const maxPages = options?.maxPages ?? 50;
  const rows: MetaInsightRow[] = [];
  let nextUrl: string | undefined = initialUrl.toString();
  let pageCount = 0;

  while (nextUrl && pageCount < maxPages) {
    pageCount += 1;
    const response = await fetch(nextUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      throw new ProviderApiError(
        `Meta insights fetch failed (HTTP ${response.status})`,
        response.status
      );
    }

    const page = (await response.json()) as MetaInsightsPage;
    for (const row of page.data ?? []) {
      if (!row.campaign_id) {
        continue;
      }
      rows.push({
        campaignId: row.campaign_id,
        campaignName: row.campaign_name,
        date: new Date(row.date_start),
        spend: Number(row.spend ?? 0),
        impressions: Number(row.impressions ?? 0),
        clicks: Number(row.clicks ?? 0),
        conversions: extractMetaConversions(row.actions, options?.conversionActionTypes),
        conversionValue: extractMetaConversionValue(
          row.action_values,
          options?.conversionActionTypes
        ),
      });
    }

    if (page.paging?.next) {
      nextUrl = page.paging.next;
    } else if (page.paging?.cursors?.after && (page.data?.length ?? 0) > 0) {
      const cursorUrl = new URL(initialUrl.toString());
      cursorUrl.searchParams.set("after", page.paging.cursors.after);
      nextUrl = cursorUrl.toString();
    } else {
      nextUrl = undefined;
    }
  }

  if (nextUrl) {
    throw new ProviderApiError(
      `Meta insights pagination exceeded maximum page limit (${maxPages}); narrow the date window to avoid truncated metrics`,
      502,
      "TRANSIENT"
    );
  }

  return rows;
};
