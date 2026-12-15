# SuperAdverts review and API test plan

Reviewed on October 15, 2026. Based on the current repository, local checks, official API documentation, and your confirmation that you have a personal Facebook account and a Google Ads account with no ads running. This is an assessment and implementation plan; live ad-account access has not been tested.

## Commercial judgment

This could become a profitable small SaaS for Indian agencies. The current product is a development MVP, and there is no evidence yet that buyers will pay or stay subscribed. Revenue potential depends on accurate data, reliable automation, and selling a specific workflow that agencies currently do manually.

Suggested first customer: an Indian agency managing 5–15 clients across Google and Meta, producing recurring client reports manually. Suggested offer: accurate branded reports plus an agency review queue for spend pacing and performance changes. The promise should be time saved and fewer reporting mistakes. Avoid promising better ROAS until outcomes are measured.

AI is not a unique differentiator: [AgencyAnalytics](https://agencyanalytics.com/pricing) and [Swydo](https://www.swydo.com/pricing/) already offer AI features. INR pricing and local onboarding can help, but a useful agency workflow and dependable support must justify switching.

Initial pricing experiment: ₹2,999/month for up to five clients, with both integrations and bounded AI usage. Test ₹5,999–₹7,999/month for a larger agency plan only after customers confirm the extra value. These are proposed experiments, not established market prices.

Illustrative revenue, assuming ₹3,000 average monthly revenue per paying agency:

| Paying agencies | Monthly revenue | Annualized revenue |
| --- | ---: | ---: |
| 10 | ₹30,000 | ₹3.6 lakh |
| 50 | ₹1.5 lakh | ₹18 lakh |
| 100 | ₹3 lakh | ₹36 lakh |

These are arithmetic scenarios, not forecasts or profit estimates. Hosting, AI, email, payment fees, support, customer acquisition, and churn reduce the amount you keep. The projections and market counts in the older business-viability document are not validated by this review. Its claims that competitors lack AI are outdated.

Before expanding features, interview 10 agency owners, observe how at least three build reports, and secure three paid pilots. Measure reporting hours saved, frequency of use, support time, and whether at least two customers renew after the first month. Treat these as proposed validation gates, not universal benchmarks.

## What exists

- Agency/client data model and agency-scoped access checks.
- Login, invitations, team roles, configurable pricing and usage-limit checks in several routes.
- Google and Meta OAuth handlers, encrypted credential storage, manual metric upserts, and sync result summaries.
- Database-backed dashboard summaries, report generation, email transport, and token-refresh handlers.
- Multiple AI provider integrations.

The presence of these components does not establish that their combined live workflow works.

## Findings to fix in order

| Priority | Finding and evidence | Required result |
| --- | --- | --- |
| Before live sync | `lib/integrations/google-ads.ts` hardcodes `v18` and requires a developer token. Google's current access process has changed. | Use a supported version, configure it explicitly, and remove the mandatory legacy developer token. |
| Before live sync | `lib/prisma.ts` decrypts only fields on the queried model. `SyncService` queries `Client` with nested Google/Meta accounts. | Ensure nested account tokens are decrypted before making API requests; verify this with encrypted stored credentials. |
| Before live sync | Both integrations pick the first accessible account. Google does not support choosing a child advertiser via a manager or supplying `login-customer-id`. | Add explicit account selection and the manager context when needed. Never infer the intended client from result order. |
| Before trusting Meta data | Meta Insights does not explicitly request `level=campaign`, ignores pagination, and sums every action type as conversions. | Fetch all campaign-level pages and map only the intended conversion events without double-counting overlapping action types. |
| Before reporting ROI | `AnalyticsService.getTopCampaigns` computes ROAS as conversions/spend. The sync queries do not capture conversion value. Agency-level summaries average stored ratios. | Store conversion value/revenue and compute ROAS as value/spend and CPA as spend/conversions over the selected period. Show unavailable when required values are absent. |
| Before reporting comparisons | Sync covers only the last seven days; account currency/timezone and conversion attribution are not persisted. | Support an initial 30–90 day backfill, consistent complete-day windows, account currency/timezone, and documented per-platform conversion definitions. Do not imply deduplicated cross-platform conversions. |
| Before customer access | `ClientService.getById` includes full linked accounts and the client GET route serializes them. | Return explicit safe account metadata. Credential fields must stay server-side, including encrypted credentials. |
| Before unattended use | There are POST handlers for token refresh and reports but no scheduler configuration or automatic sync worker in this repository. | Configure a scheduler that can call those handlers, run sync before reporting, refresh Google tokens before sync, handle Meta reconnection, and show last success/error. |
| Before customer access | Analytics and competitor pages contain demo data; dashboard empty-data fallbacks show invented campaigns. `InsightService` uses random mock recommendations when providers fail or AI is disabled. | Separate demo mode from customer data. Empty accounts must show empty states. AI failure must show unavailable, not invented performance claims. |
| Before self-service sales | Billing simulates successful Razorpay checkout, uses a hardcoded current plan, and displays static invoices. | Implement real checkout, verified server-side payment/webhook handling, subscription status, real invoices, and consistent plan enforcement. Manual invoicing can support the first pilots. |

Also add focused checks for OAuth state binding/replay, tenant isolation, data accuracy, pagination, expired tokens, and idempotent re-sync. The present signed state has expiry but callbacks do not validate the current signed-in user against the initiating user or consume a one-time state value. These need review before public launch.

## Google Ads: current setup for this app

Google retired developer tokens on September 9, 2026. Access levels now belong to the Google Cloud project used for OAuth credentials. New applications should go through Cloud Console, not the old Ads manager API Center. A manager account is useful for managing multiple advertisers but is no longer required merely to obtain API access. See [Google's migration notice](https://developers.google.com/google-ads/api/docs/api-policy/developer-token).

The code must be updated before this process will work end to end. A supported version such as v25 is listed in [Google's version schedule](https://developers.google.com/google-ads/api/docs/sunset-dates); v18 is absent from the supported versions. Choose the supported version and verify the actual queries against it.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select the project that owns the app's OAuth client. Existing `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` fields are populated in `.env.local`; verify their project and credentials rather than automatically replacing them.
2. Enable Google Ads API in that same project. Open its Google Ads API Overview page and inspect the API access level.
3. To read your existing ordinary Ads account, apply for Explorer access. Test access is limited to designated test accounts, even if your ordinary account has never spent money. See [access levels](https://developers.google.com/google-ads/api/docs/api-policy/access-levels).
4. Configure Google Auth Platform branding/audience and a Web application OAuth client. During testing, add your Google account to the test-user list. Configure the `https://www.googleapis.com/auth/adwords` scope. This project uses a user-consent OAuth flow; do not replace it with an API key or assume a service-account key will work with the existing code. See [OAuth guidance](https://developers.google.com/google-ads/api/docs/oauth/overview) and [Cloud project setup](https://developers.google.com/google-ads/api/docs/oauth/cloud-project).
5. Add this exact local authorized redirect URI to the OAuth client: `http://localhost:3000/api/integrations/google-ads/callback`. Configure a separate exact HTTPS callback for the deployment you actually use.
6. Set the matching local environment values and restart the server:

   ```dotenv
   GOOGLE_CLIENT_ID=<your web OAuth client ID>
   GOOGLE_CLIENT_SECRET=<your web OAuth client secret>
   GOOGLE_REDIRECT_URI=http://localhost:3000/api/integrations/google-ads/callback
   NEXTAUTH_URL=http://localhost:3000
   ```

7. Sign into SuperAdverts, create a dedicated test client, and use its menu: Connect Google Ads → grant consent → choose the intended advertiser account → Sync data. The account-choice step requires the code change described above.
8. First verify customer metadata and campaign listing separately from metric retrieval. With no served ads, performance data can legitimately be empty. Treat a successful authenticated request with zero rows as success.

For a no-spend sandbox, create a designated test manager and a test advertiser under it using [Google's test-account instructions](https://developers.google.com/google-ads/api/docs/best-practices/test-accounts). These accounts do not serve ads and have no serving metrics. They test authentication, permissions, account selection, and campaign structure; they cannot prove reporting accuracy.

In Google's OAuth Testing publishing status, refresh tokens for this scope can expire after seven days. Plan reconnection accordingly while testing; see [common errors](https://developers.google.com/google-ads/api/docs/get-started/common-errors).

## Meta: starting from a personal Facebook account

A Facebook login is the identity used to authorize access. You additionally need an active ad account that identity can access and a developer app. You do not need to launch paid campaigns to test account discovery. See [Meta's getting-started guide](https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started).

1. Open [Meta Ads Manager](https://adsmanager.facebook.com/) and confirm whether you already have an ad account. If not, complete Meta's account setup. Record the ad account ID. Create/configure a business portfolio if the app/account onboarding flow requires it.
2. Register your account at [Meta for Developers](https://developers.facebook.com/) and create an app with the Marketing API use case/product supported by the current dashboard.
3. Give your own Facebook identity the appropriate app role and permission to access the intended ad account. Start by testing your own assets in development; external customers have additional permission/review requirements. Meta's [official Postman collection](https://www.postman.com/meta/facebook-marketing-api/documentation/0zr4mes/facebook-marketing-api-mapi) distinguishes own-account Standard Access from Advanced Access for others.
4. For this reporting-only MVP, begin with `ads_read`. The current default also requests `ads_management` and `business_management`; reduce requested scopes unless an implemented feature actually needs them.
5. Configure the app's login/OAuth settings for the callback used by this project. Use an exact authorized URI. For a shared development deployment, use HTTPS: `https://<your-development-host>/api/integrations/meta/callback`. Local-host rules vary with the app's login configuration; inspect the current dashboard instead of assuming any arbitrary local callback is accepted.
6. Set `META_APP_ID`, `META_APP_SECRET`, `META_REDIRECT_URI`, `META_API_VERSION`, and `META_SCOPES=ads_read` in `.env.local`. Meta app ID/secret are placeholders in the inspected configuration. Use a currently supported version offered by the app dashboard; the code's default v19.0 needs review.
7. Restart the app and use Connect Meta Ads for the dedicated test client. Verify `/me/adaccounts` returns the intended account, then test account metadata and Insights. The existing code stores the first account; implement a picker before using multiple accounts.
8. An account with no delivered ads should return empty performance data. Report that clearly instead of creating example metrics.

Before onboarding other agencies, complete the relevant Meta app review/permission access requirements and any business verification requested by the dashboard. Document consent, disconnect/deletion, token expiry, and reconnection. Do not assume the development setup for your own account grants public customer access.

## Meaningful sync test sequence

1. **Offline fixtures:** use recorded/synthetic API responses in an isolated test database. Verify cost-micros conversion, selected Meta action mapping, campaign/day uniqueness, pagination, conversion value, and repeat sync. Mark fixture data as demo.
2. **Google sandbox:** prove OAuth/account selection and successful empty metric retrieval without spend. Create paused test campaign structures if needed.
3. **Your own accounts:** after appropriate API access, prove the real account connections and honest empty states. Verify expiry/reconnection and ensure credentials never appear in client JSON or browser logs.
4. **Agency pilot with historical data:** obtain explicit authorization from a willing agency and compare at least seven complete days against the native Ads interfaces using identical date ranges, account currency/timezone, conversion definitions, and attribution settings. Explain delayed conversions and refresh history. This is preferable to buying ads solely to manufacture test data.
5. **Automation:** run scheduled sync before report generation, show last success, and simulate token expiry, rate limiting, partial failures, and repeated jobs. Never report a failed provider as successfully current.

You do not have to run ads now. A paid campaign is an optional later source of performance data and requires a separately chosen campaign and budget.

## Suggested implementation sequence

1. First: supported Google API/access model, credential-safe reads, token decryption, explicit account selection, on-demand refresh, and empty-state handling.
2. Next: correct Meta collection and conversion/value calculations, currency/timezone, backfill, and metric reconciliation against a real account.
3. Then: scheduled sync and reports, agency branding, configurable recipient lists, delivery tracking, and reviewable evidence-based alerts.
4. Commercial pilot: three agencies, manual onboarding/invoicing, measured reporting savings, and renewal feedback. Add production payment automation as demand becomes clear.
5. Public launch: permissions/reviews, tenant isolation checks, reliable jobs, credential handling, disconnect/deletion, honest product claims, and real subscription enforcement.

This is an order of work, not a guaranteed calendar estimate; platform approval and debugging times vary. Defer competitor intelligence and additional AI providers while validating the core reporting workflow.

## Checks performed

- `npm run typecheck`: passed.
- `npm run build`: passed with Next.js 15.5.9.
- `npm run lint`: failed because the existing untracked `scripts/run-turso-migration.ts` contains two `no-explicit-any` warnings at lines 105 and 136 and the command permits zero warnings.
- Inspected credential configuration presence without printing secrets. Populated Google fields are not proof of validity or API approval.
- No live OAuth, account-level API call, payment, ad launch, or email send was performed. The source findings still require integration verification after fixes.
- Restored the tracked TypeScript configuration after Next.js altered it during the build. Application source code was not changed as part of this assessment.
