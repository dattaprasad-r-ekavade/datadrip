# SuperAdverts Setup Guide

Operator setup for **Google Ads (Cloud-project Ads API model)**, **Meta Ads (Entity Business Portfolio + Day-1 CSV/Sheets fallback)**, **AI Providers**, **Turso / SQLite**, and **Production Auth & Cron**.

> **Operator vs. Agency boundary:** All Google Cloud Console, Meta Developer App, and environment variable setup below is a **one-time SuperAdverts operator job**. Agency customers never create developer apps or paste API keys—they either upload authorized CSV/Google Sheets exports on Day 1 or click **Connect Google Ads / Connect Meta Ads** once and select client accounts from the MCC / ad-account picker.

---

## Day-1 Fast Path: Zero-API CSV & Google Sheets Onboarding

Before waiting on Google OAuth sensitive-scope verification or Meta App Review, agencies can onboard immediately using SuperAdverts' zero-API importer:

1. Create a client under `/dashboard/clients`.
2. Open the client's **Import CSV / Google Sheets** flow (backed by `lib/services/import-metrics.ts`).
3. Either:
   - Upload a native **Google Ads** or **Meta Ads Manager** daily campaign CSV export (date, campaign, spend, impressions, clicks, conversions, conversion value, currency), or
   - Paste the read-only **Google Ads Script** (shown in the app from `GOOGLE_ADS_SHEETS_SCRIPT_TEMPLATE`) into **Google Ads → Tools → Bulk Actions → Scripts** to push daily rows into an agency-owned Google Sheet and import from that Sheet.
4. Run **Campaign Assessments**, **Keyword Research** (from redacted search-term CSVs), **Reports**, **Ad Copywriting**, and **MCP Hub** immediately—all powered by the same `CampaignMetric` store.

---

## Step 1: Google Cloud Project & Ads API Access (Post–Sep 9, 2026 Model)

Google retired legacy Google Ads developer tokens on **September 9, 2026**. API eligibility is now governed directly by your **Google Cloud project's Ads API access level**, while agency staff sign in via OAuth 2.0 (`https://www.googleapis.com/auth/adwords`).

> **No mandatory developer token:** SuperAdverts targets `GOOGLE_ADS_API_VERSION="v25"` by default and does **not** require `GOOGLE_ADS_DEVELOPER_TOKEN`. Only set `GOOGLE_ADS_DEVELOPER_TOKEN` if you are temporarily testing a legacy environment that still expects the header.

### 1.1 Create the Google Cloud Project & Enable Google Ads API

1. Go to [Google Cloud Console](https://console.cloud.google.com).
2. Create or select a dedicated production project (for example `superadverts-prod`).
3. Go to **APIs & Services → Library**, search for **Google Ads API**, and click **Enable**.

### 1.2 Configure OAuth Consent Screen & Sensitive-Scope Verification

Google Ads API uses the sensitive OAuth scope `https://www.googleapis.com/auth/adwords` (Google does not offer a separate read-only Ads scope; SuperAdverts issues reporting/discovery requests only).

1. Go to **Google Auth Platform / APIs & Services → OAuth consent screen**:
   - **Audience / User Type:** External
   - **App name:** `SuperAdverts`
   - **Authorized domains:** `superadverts.in` (your canonical domain)
   - **Privacy Policy & Terms URLs:** `https://www.superadverts.in/privacy` and `https://www.superadverts.in/terms`
   - **Scopes:** Add `https://www.googleapis.com/auth/adwords`
2. While in **Testing** mode, add your operator/sandbox Google accounts under **Test users** (note: Testing-mode refresh tokens expire after 7 days).
3. Before onboarding external agencies, publish the app to **In production** and submit [Google OAuth Sensitive Scope Verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) (include a screencast showing agency sign-in, OAuth consent, MCC account selection, and reporting dashboard).

### 1.3 Create Web OAuth Credentials

1. Go to **APIs & Services → Credentials → + Create Credentials → OAuth client ID**.
2. **Application type:** Web application.
3. **Authorized redirect URIs:**
   ```text
   http://localhost:3000/api/integrations/google-ads/callback
   https://www.superadverts.in/api/integrations/google-ads/callback
   ```
   *(Exact match—no trailing slash.)*
4. Copy the **Client ID** (`GOOGLE_CLIENT_ID`) and **Client Secret** (`GOOGLE_CLIENT_SECRET`).

### 1.4 Sequence Google Cloud Ads API Access Levels

Check your Cloud project's Google Ads API access tier in Google Cloud / Ads API access management (an ordinary empty Google Ads account is still a production account and requires Explorer or Basic access):

| Access Tier | Daily Ops Limit | What It Unlocks | When to Use |
| --- | --- | --- | --- |
| **Test Account** | Test accounts only | End-to-end OAuth & sync testing against Google Ads test manager/client accounts | Initial sandbox verification |
| **Explorer** | 2,880 ops/day | Live production campaign reporting, MCC child discovery (`customer_client`), and `search_term_view` queries. **Excludes Keyword Planner.** | Pilot live reporting + passing the 10 live onboarding gates |
| **Basic** | 15,000 ops/day | Everything in Explorer plus live Keyword Planner (`generateKeywordIdeas`, 1 req/sec/customer—enforced by `ProviderRateSlot`) | Full Keyword Research Studio live planning |

SuperAdverts automatically degrades gracefully when a Cloud project is on **Explorer** access: live Keyword Planner calls return `PLANNING_UNAVAILABLE_USE_CSV`, and the Keyword Studio displays the Search-Term CSV upload banner instead of failing.

### 1.5 Agency Onboarding & MCC Support

Agencies connect Google **once** at the agency level (`ProviderAuthorization`), and SuperAdverts discovers directly accessible accounts plus MCC child advertisers via `customer_client`. Selecting a child account persists both `externalAccountId` and the manager `loginCustomerId` on `AdAccountLink` so multiple clients share one encrypted authorization with strict client/agency isolation.

---

## Step 2: Meta Ads Setup (Verified Entity Business Portfolio)

For live Meta Marketing API syncing (`ads_read` read-only reporting):

1. **Business Ownership Requirement:** Own the production Meta App inside a **verified legal entity's Meta Business Portfolio** administered by an **unbanned Business Admin in good standing** (incorporation, PAN, GST verification).
   - **Important:** Never create a duplicate personal Facebook profile to bypass a restricted/banned personal Ad Manager account—Meta treats ban evasion as an account-integrity violation that can disable the production app. Use the **Day-1 CSV / Google Sheets importer** for Meta until an eligible entity Business Admin completes Business Verification.
2. **Create & Configure the Meta App:**
   - App type: Business / Marketing API
   - Valid OAuth Redirect URIs:
     ```text
     http://localhost:3000/api/integrations/meta/callback
     https://www.superadverts.in/api/integrations/meta/callback
     ```
   - Requested scope: `META_SCOPES="ads_read"` (minimal read-only scope for pilot reporting; add `business_management` only when needed for portfolio discovery).
   - API version: `META_API_VERSION="v22.0"` (default in `lib/env.ts`).
3. **Complete Business Verification & App Review:**
   - Complete Meta Business Verification on the Business Portfolio.
   - Submit **App Review** for `ads_read` **Advanced Access** before allowing external agency staff outside app roles to connect live Meta accounts.
4. **Token Lifecycle Note:** Meta long-lived user tokens typically last ~60 days (or can expire earlier / have separate `data_access_expires_at`). SuperAdverts stores actual expiry metadata on `ProviderAuthorization` and surfaces `Reconnect required` rather than assuming indefinite refresh.

---

## Step 3: AI Provider Configuration

SuperAdverts supports OpenAI, Anthropic, Google Gemini, and Azure OpenAI via `/admin/ai-providers` (encrypted at rest in `AIProvider`).

1. Start the app and sign in as a `SUPER_ADMIN` user.
2. Navigate to `/admin/ai-providers`.
3. Add at least one enabled provider with its API key, model name, and priority.
4. Optionally configure model routing and per-agency AI credit quotas under the admin panel (`QuotaOverride` / `PlanTier`).

---

## Step 4: Environment Variables (`.env.local` & Vercel)

Generate fresh, **distinct** high-entropy secrets for every environment (never reuse `NEXTAUTH_SECRET` as `TOKEN_ENCRYPTION_KEY`, and never commit real values to git):

```env
# Database: local SQLite for dev, or Turso/libSQL for staging/production
DATABASE_URL="file:./prisma/dev.db"
# TURSO_DATABASE_URL="libsql://<your-db>.turso.io"
# TURSO_AUTH_TOKEN="<your-turso-token>"

# Auth.js v5 / NextAuth (generate with: openssl rand -base64 32)
AUTH_SECRET="<generate: openssl rand -base64 32>"
NEXTAUTH_SECRET="<same value as AUTH_SECRET>"
AUTH_URL="http://localhost:3000"
NEXTAUTH_URL="http://localhost:3000"
# Set AUTH_TRUST_HOST=true behind Vercel / reverse proxies
AUTH_TRUST_HOST="true"

# Token & Credential Encryption (MUST be a DIFFERENT 32-byte secret from AUTH_SECRET)
TOKEN_ENCRYPTION_KEY="<generate: openssl rand -base64 32>"
# Optional: set ONLY during zero-downtime key rotation (see scripts/rotate-encryption-key.ts)
# TOKEN_ENCRYPTION_KEY_PREVIOUS=""

# Signed single-use OAuth state secret (DIFFERENT secret)
OAUTH_STATE_SECRET="<generate: openssl rand -base64 32>"

# Google Ads OAuth (Cloud-project Ads API model)
GOOGLE_CLIENT_ID="<your-google-oauth-client-id>"
GOOGLE_CLIENT_SECRET="<your-google-oauth-client-secret>"
GOOGLE_REDIRECT_URI="http://localhost:3000/api/integrations/google-ads/callback"
GOOGLE_ADS_API_VERSION="v25"
# Optional legacy header only — leave unset for post-Sep 2026 Cloud-project access
# GOOGLE_ADS_DEVELOPER_TOKEN=""

# Meta Marketing API OAuth (leave unset until verified entity Business Portfolio is ready)
META_APP_ID=""
META_APP_SECRET=""
META_REDIRECT_URI="http://localhost:3000/api/integrations/meta/callback"
META_API_VERSION="v22.0"
META_SCOPES="ads_read"

# Cron & Background Workers (min 16 chars; sent as Authorization: Bearer <CRON_SECRET>)
CRON_SECRET="<generate: openssl rand -hex 24>"
```

### Rotating `TOKEN_ENCRYPTION_KEY` Safely

If a secret ever needs rotation:
1. Set `TOKEN_ENCRYPTION_KEY_PREVIOUS` to the old key and `TOKEN_ENCRYPTION_KEY` to a newly generated 32-byte secret.
2. Run `npx tsx scripts/rotate-encryption-key.ts` to re-encrypt `ProviderAuthorization`, `GoogleAccount`, `MetaAccount`, `AIProvider`, and `McpConnection` rows in place.
3. Verify decryption, then unset `TOKEN_ENCRYPTION_KEY_PREVIOUS`.

---

## Step 5: Database Migrations & Local Startup

### Local Development (SQLite)

```bash
npm install
npx prisma migrate dev
npm run dev
```

### Staging / Production (Turso / libSQL)

```bash
# Dry-run or apply additive migrations with schema-aware baselining:
npx tsx scripts/run-turso-migration.ts
```

> Never run `prisma/seed.ts` in production (`NODE_ENV=production` is blocked in code to prevent seeding demo credentials).

---

## Step 6: Pre-Launch Verification & Acceptance Gates

1. **Automated Onboarding & Security Suite:**
   ```bash
   npx tsx scripts/validate-onboarding.ts
   npm run typecheck
   npm run lint
   ```
2. **Live Provider Acceptance Gates (`P0.3.6`):**
   Execute all 10 live gates in [docs/client-onboarding-token-validation.md](client-onboarding-token-validation.md#L113-L128) against authorized Google Ads (single advertiser + MCC) and Meta accounts:
   - Empty Google advertiser zero-row sync
   - Google MCC child discovery & reporting with `login-customer-id`
   - Meta empty-state sync with verified `ads_read` scopes
   - Expired Google token auto-refresh
   - Revoked grant / removed account status accuracy (`Reconnect required` / `Access denied`)
   - Multi-client shared authorization isolation
   - Manual unauthorized advertiser ID rejection
   - Cross-agency session rejection
   - OAuth cancel / lost session / state replay recovery
   - Single-client disconnect preserving sibling client links
3. **7-Day Metric Reconciliation (`P1.1.4`):**
   Compare 7+ complete consecutive days against native Google Ads & Meta Ads Manager CSV exports:
   ```bash
   npx tsx scripts/reconcile-7day-exports.ts --platform GOOGLE --native path/to/google-7d.csv --client-id <clientId>
   ```
   (Or compare two CSVs directly with `--superadverts path/to/superadverts-export.csv`.)

---

## Troubleshooting

### `redirect_uri_mismatch`
- Confirm the callback URI in Google Cloud Console / Meta App Settings **exact-matches** `GOOGLE_REDIRECT_URI` / `META_REDIRECT_URI` (protocol, `www.` subdomain, path, no trailing slash).

### `Access blocked: This app has not completed the Google verification process`
- Your OAuth consent screen is in **Testing** mode and the signing-in Google account is not listed under **Test users**, or OAuth Sensitive Scope Verification (`adwords`) is not yet approved for production users.

### `PLANNING_UNAVAILABLE_USE_CSV` / `DEVELOPER_TOKEN_NOT_APPROVED` / `ACTION_NOT_PERMITTED`
- Your Google Cloud project is currently on **Test** or **Explorer** Ads API access. Campaign reporting works on Explorer, while live Keyword Planner requires **Basic** access—use the Search-Term CSV upload tab in `/dashboard/keywords` in the meantime.

### `UntrustedHost` on Production / `next start`
- Ensure `AUTH_URL` matches the canonical public origin (`https://www.superadverts.in`) and `AUTH_TRUST_HOST=true` is set.
