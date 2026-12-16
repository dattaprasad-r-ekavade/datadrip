# SuperAdverts engineering and launch checklist

> **Status:** All **37 / 37 engineering & automated validation tasks complete** and live on `https://www.superadverts.in/` (production Turso migrated, `68 / 68` tests passing). Public launch **ON HOLD** pending the 3 remaining external validation gates (`P0.3.6`, `P1.1.4`, `P4.6.1`).
> **Current Mainline:** Deployed from `origin/main` (`ff964c2` + tasklist sync). Ready for Day-1 CSV/Sheets agency pilots immediately.
> [AI product and operations plan](docs/ai-product-and-operations.md) · [Monthly cost calculator](docs/operating-cost-calculator.html)

## Progress Overview

<!-- PROGRESS_START -->
**Overall Completion:** `37 / 40` (**93%**) `██████████████████████░░`

| Complexity Tier | Done | Total | Progress | Visual |
| --- | ---: | ---: | ---: | --- |
| Tier 1 — Low | 8 | 8 | 100% | `████████████████████` |
| Tier 2 — Medium | 13 | 13 | 100% | `████████████████████` |
| Tier 3 — High | 12 | 12 | 100% | `████████████████████` |
| Tier 4 — Very High | 4 | 7 | 57% | `███████████░░░░░░░░░` |
| **Total** | **37** | **40** | **93%** | `███████████████████░` |

```mermaid
xychart-beta
    title "SuperAdverts Task Completion by Complexity Tier (%)"
    x-axis ["Tier 1: Low (8/8)", "Tier 2: Med (13/13)", "Tier 3: High (12/12)", "Tier 4: V.High (4/7)", "Overall (37/40)"]
    y-axis "Completed (%)" 0 --> 100
    bar [100, 100, 100, 57, 93]
```
<!-- PROGRESS_END -->

## Recommended first steps

**Product goal** — Help agencies find which campaigns need work, check the evidence, research keywords and offers, draft better ads and approve the next test through the app or an AI assistant.

1. Knock out **Tier 1 (Low)** security, tenant-isolation, and runtime defects first, adding regression tests alongside each fix.
2. Move into **Tier 2 (Medium)** for RBAC, repeatable migrations, automated CI, accurate Google/Meta metrics, and the Day-1 CSV/Google Sheets onboarding fallback.
3. Build **Tier 3 (High)** durable queues, telemetry/quotas, billing, and core AI workflows (assessment, copywriting, sourced research).
4. Complete **Tier 4 (Very High)** bidirectional MCP, keyword discovery, load validation, live provider approvals, and the 3-agency paid pilot.

---

## Classification & Priority Legend

- **Tasks are ordered by implementation complexity** (Tier 1 Low → Tier 4 Very High) while retaining their original priority IDs:
  - **P0** — Critical Security, Tenant Isolation & Integration Blockers (must pass before any external customer account connects)
  - **P1** — Data Accuracy, Reporting Reliability & Honest UX Gates (must pass before any customer relies on numbers/reports)
  - **P2** — Self-Service Billing, Commercial Claims & Public Surface (must pass before public self-service launch)
  - **P3** — Operating Cost, Tenant Limits, Queued Workloads & Load Validation
  - **P4** — New Positioning & MCP Ecosystem
- **Item Type:** `[Defect]` (verified bug/security flaw) · `[Validation]` (audit/CI/reconciliation/live gate) · `[Planned Feature]` (new capability)

---

## Complexity Tier 1 — Low (Surgical Fixes & Quick Wins)
*Isolated 1–3 file fixes, immediate security/runtime defects, minimal schema impact.*

- [x] **P0.1.3 `[Defect]` `[Complexity: Low]` Fix broken settings client mutation importing Prisma into a `"use client"` component**
  - **Source:** [app/(protected)/dashboard/settings/client-page.tsx:1-26](app/%28protected%29/dashboard/settings/client-page.tsx#L1-L26), [app/api/agency/me/route.ts:35-73](app/api/agency/me/route.ts#L35-L73)
  - **Issue:** `client-page.tsx` is marked `"use client"` and directly imports `AgencyService` (which imports `lib/prisma.ts`) to call `AgencyService.update(...)` in the browser instead of calling `PATCH /api/agency/me`.
  - **Dependencies:** P0.1.2.
  - **Acceptance Criteria:**
    - Replace `AgencyService.update` in `settings/client-page.tsx` with `fetch("/api/agency/me", { method: "PATCH", ... })` and surface API validation/permission errors cleanly.
    - Verify no client bundle imports `@/lib/prisma` or server-only services (`next build` succeeds cleanly and settings update works in browser).

- [x] **P0.1.4 `[Defect]` `[Complexity: Low]` Align Edge middleware role/super-admin mapping with server auth callbacks**
  - **Source:** [middleware.ts:6,32](middleware.ts#L6), [auth.config.ts:5-34](auth.config.ts#L5-L34), [auth.ts:57-89](auth.ts#L57-L89)
  - **Issue:** `middleware.ts` instantiates `NextAuth(authConfig)`, which lacks the `jwt` and `session` callbacks defined in `auth.ts`. As a result, `session.user.isSuperAdmin` is missing in middleware, redirecting valid super admins from `/admin*` back to `/dashboard` (verified in review checks).
  - **Dependencies:** None.
  - **Acceptance Criteria:**
    - Move Edge-safe `jwt` and `session` claim mapping (`id`, `role`, `isSuperAdmin`, `agencyId`) into `auth.config.ts` (keeping DB queries in `auth.ts`).
    - Authenticated `SUPER_ADMIN` renders `/admin`, `/admin/ai-providers`, `/admin/pricing`, `/admin/system-config`, and `/admin/integrations` with HTTP 200; non-super-admin users still redirect to `/dashboard`.

- [x] **P0.2.2 `[Defect]` `[Complexity: Low]` Escape HTML/template interpolations in report generation (XSS / HTML injection)**
  - **Source:** [lib/reports/template.ts:23-78](lib/reports/template.ts#L23-L78), [app/api/reports/[id]/preview/route.ts:34-36](app/api/reports/%5Bid%5D/preview/route.ts#L34-L36)
  - **Issue:** `renderReportHtml` interpolates `clientName`, `summary`, and `metric.platform` unescaped into HTML served with `Content-Type: text/html`.
  - **Dependencies:** None.
  - **Acceptance Criteria:**
    - Escape all dynamic text fields (`&`, `<`, `>`, `"`, `'`) before HTML interpolation and add safe response headers (`Content-Security-Policy` / `X-Content-Type-Options: nosniff`) on `/api/reports/[id]/preview`.
    - Unit test confirms `<script>` or attribute payloads in `clientName` or `summary` render as escaped entities.

- [x] **P0.1.1 `[Defect]` `[Complexity: Low]` Fix write-before-ownership-check IDOR in insight status updates**
  - **Source:** [app/api/insights/route.ts:57-61](app/api/insights/route.ts#L57-L61), [lib/services/insight.ts:187-200](lib/services/insight.ts#L187-L200)
  - **Issue:** `PATCH /api/insights` calls `InsightService.updateStatus(id, status)` before checking `user.agencyId !== updated.client.agencyId`, allowing any non-`MEMBER` user in Agency B to mutate Agency A's insight status before receiving `403`.
  - **Dependencies:** None.
  - **Acceptance Criteria:**
    - Scope the update query with `agencyId` (lookup + conditional update or `updateMany` with `{ id, client: { agencyId } }` when not `isSuperAdmin`) so unauthorized cross-agency `PATCH` performs zero DB writes.
    - Automated test verifies Agency B `ADMIN` receives `403`/`404` and Agency A's `Insight.status` and `resolvedAt` remain unchanged.

- [x] **P1.3.1 `[Defect]` `[Complexity: Low]` Fix report API response shape, dynamic period labels, and UI error handling**
  - **Source:** [app/api/reports/generate/route.ts:40-42](app/api/reports/generate/route.ts#L40-L42), [app/(protected)/dashboard/reports/page.tsx:77-78,146](app/%28protected%29/dashboard/reports/page.tsx#L77-L78), [lib/services/report.ts:48-51](lib/services/report.ts#L48-L51)
  - **Issue:** `POST /api/reports/generate` returns the `Report` without `client: { id, name }`, whereas `ReportsPage` prepends it to state and immediately reads `report.client.name` (crashing the client list render). `ReportService.generateForClient(clientId, days)` also hardcodes `"for the last 7 days"` even when `days=30` is passed.
  - **Dependencies:** P0.2.2.
  - **Acceptance Criteria:**
    - Include `client: { select: { id: true, name: true } }` in `ReportService.generateForClient` (matching `listReportsByAgency`) and verify `ReportsPage` renders newly generated reports without error.
    - Parameterize report title, summary text, and period label dynamically from `days` / `periodStart` / `periodEnd` (e.g., 7-day weekly vs 30-day monthly vs custom).

- [x] **P0.2.1 `[Defect]` `[Complexity: Low]` Strip credential and secret fields from service/API responses**
  - **Source:** [lib/services/client.ts:33-55](lib/services/client.ts#L33-L55), [app/api/clients/[id]/route.ts:21,37](app/api/clients/%5Bid%5D/route.ts#L21), [app/api/invitations/route.ts:23-24](app/api/invitations/route.ts#L23-L24), [lib/services/invitations.ts:33-38](lib/services/invitations.ts#L33-L38), [app/api/team/route.ts:72-77](app/api/team/route.ts#L72-L77), [lib/services/ai-provider.ts:26-30](lib/services/ai-provider.ts#L26-L30), [app/api/admin/ai-providers/route.ts:11-12](app/api/admin/ai-providers/route.ts#L11-L12)
  - **Issue:**
    - `ClientService.getById` returns `metaAccount: true, googleAccount: true` (serializing `accessToken` and `refreshToken` on `GET /api/clients/[id]`).
    - `InvitationService.listByAgency` returns raw invitation `token` on `GET /api/invitations`.
    - `PATCH /api/team` runs `prisma.user.update` without `select`, returning `hashedPassword`.
    - `AIProviderService.list` / `create` / `update` return `apiKey`.
  - **Dependencies:** None.
  - **Acceptance Criteria:**
    - Use explicit safe Prisma `select` projections on all 4 services/routes; expose only connection metadata (`id`, `accountId`/`customerId`, `tokenExpiry`, status) and masked hints where needed.
    - Automated API tests assert response JSON never contains `accessToken`, `refreshToken`, `hashedPassword`, `apiKey`, or invitation `token`.

- [x] **P0.2.3 `[Defect]` `[Complexity: Low]` Remove tracked development database from Git and harden seed/auth secrets**
  - **Source:** `prisma/dev.db` (tracked in git), [prisma/seed.ts:100,278-279](prisma/seed.ts#L100), [lib/env.ts:19](lib/env.ts#L19), [app/api/cron/generate-reports/route.ts:7-14](app/api/cron/generate-reports/route.ts#L7-L14), [app/api/cron/refresh-tokens/route.ts:7-14](app/api/cron/refresh-tokens/route.ts#L7-L14)
  - **Issue:**
    - Git tracks `prisma/dev.db` with a super-admin record and a password hash. Its relationship to the demo seed was not verified.
    - `CRON_SECRET` is optional in `lib/env.ts:19`; if unset, `token === env.CRON_SECRET` is unsafe/unconfigured.
    - No rate limiting exists on credentials login (`auth.ts`), `/api/invitations/accept`, or password reset/auth flows.
    - Production auth failed locally with `UntrustedHost` using only `NEXTAUTH_URL` until `AUTH_URL` was set.
  - **Dependencies:** None.
  - **Acceptance Criteria:**
    - Remove `prisma/dev.db` (and ensure `prisma/*.db*` / `prisma/prisma/*.db*` are in `.gitignore`); review git history exposure and rotate any reused credentials/secrets.
    - Guard `prisma/seed.ts` so demo accounts (`demo@superadverts.io`, `admin@superadverts.io`) cannot be seeded when `NODE_ENV === "production"`.
    - Require non-empty `CRON_SECRET` (minimum length + timing-safe comparison) on all cron/worker endpoints; return `500`/`401` safely if missing.
    - Add rate limiting / brute-force protection on login and invitation acceptance; document `AUTH_URL` / `AUTH_TRUST_HOST` in deployment docs per Auth.js v5 guidance.

- [x] **P0.3.1 `[Defect]` `[Complexity: Low]` Fix credential decryption for nested reads and server-only token access**
  - **Source:** [lib/prisma.ts:78-131](lib/prisma.ts#L78-L131), [lib/services/sync.ts:32-60,103-107](lib/services/sync.ts#L32-L60), [scripts/validate-onboarding.ts:103-121](scripts/validate-onboarding.ts#L103-L121)
  - **Issue:** `decryptResult` in `lib/prisma.ts` only inspects top-level fields of the queried `model`. Because `SyncService.syncClient` queries `prisma.client.findUnique({ include: { metaAccount: true, googleAccount: true } })`, tokens stay encrypted (`enc:v1:...`) and are sent verbatim as `Bearer enc:v1:...` headers.
  - **Dependencies:** P0.2.1 (safe client DTOs so decryption never leaks into API responses).
  - **Acceptance Criteria:**
    - Fetch credentials via a dedicated server-only credential service (querying the authorization/account model directly or recursively decrypting nested sensitive relations inside server-only reads while keeping client-facing DTOs secret-free).
    - `SyncService` sends plaintext decrypted access tokens in mocked HTTP calls and never sends `enc:v1:*`.

---

## Complexity Tier 2 — Medium (Focused Refactors, Core Reliability & Fallbacks)
*Multi-file changes, schema/migration fixes, test suite setup, accurate metrics, and CSV/Sheets fallback.*

- [x] **P0.1.2 `[Defect]` `[Complexity: Medium]` Restrict plan mutations and audit member RBAC across all agency/client mutations**
  - **Source:** [app/api/agencies/[id]/route.ts:48-70](app/api/agencies/%5Bid%5D/route.ts#L48-L70), [lib/services/agency.ts:11-17](lib/services/agency.ts#L11-L17), [app/api/clients/[id]/route.ts:47-121](app/api/clients/%5Bid%5D/route.ts#L47-L121), [app/api/clients/route.ts:7-61](app/api/clients/route.ts#L7-L61), [app/api/reports/generate/route.ts:6-47](app/api/reports/generate/route.ts#L6-L47), [app/api/sync/clients/[id]/route.ts:10-44](app/api/sync/clients/%5Bid%5D/route.ts#L10-L44), [app/api/insights/generate/route.ts:7-70](app/api/insights/generate/route.ts#L7-L70)
  - **Issue:** `PATCH /api/agencies/[id]` lets any agency user (including `MEMBER`) submit `plan` in `UpdateAgencyInput` and change their own subscription tier without billing authority or super-admin role. Additionally, `MEMBER` restrictions are missing on `POST/PATCH/DELETE` client routes and `PATCH /api/agencies/[id]`.
  - **Dependencies:** None.
  - **Acceptance Criteria:**
    - Reject `plan` updates on `PATCH /api/agencies/[id]` unless `isSuperAdmin` or verified billing-webhook/service path; remove `plan` from self-service agency settings schemas.
    - Define and enforce an explicit RBAC matrix (`SUPER_ADMIN`, `ADMIN`, `MEMBER`) across every mutating route (`agencies`, `clients`, `integrations`, `sync`, `reports`, `insights`, `team`, `invitations`).
    - Automated tests verify `MEMBER` and cross-agency callers get `403` on disallowed mutations and cannot escalate `plan` or `role`.

- [x] **P0.4.1 `[Defect]` `[Complexity: Medium]` Fix non-idempotent pricing migration, destructive Turso SQL, and libSQL timestamp mismatch**
  - **Source:** [prisma/migrations/20260108162310_add_invitations_and_pricing_tier/migration.sql:25-45](prisma/migrations/20260108162310_add_invitations_and_pricing_tier/migration.sql#L25-L45), [turso-complete-migration.sql:218-238](turso-complete-migration.sql#L218-L238), [scripts/run-turso-migration.ts:105,136](scripts/run-turso-migration.ts#L105), [docs/india-launch-review-2026-12-15.md:60-61,70](docs/india-launch-review-2026-12-15.md#L60-L61)
  - **Issue:**
    - Second migration drops and recreates `PricingPlan` with NOT NULL `tier` without mapping existing rows, failing on populated DBs.
    - `turso-complete-migration.sql` runs `DROP TABLE IF EXISTS "PricingPlan"` on line 220 (destructive on populated DBs).
    - `scripts/run-turso-migration.ts` has 2 `@typescript-eslint/no-explicit-any` warnings (lines 105, 136), failing `npm run lint` (`--max-warnings=0`).
    - Native SQLite writes integer timestamps whereas `@prisma/adapter-libsql` writes/expects ISO text timestamps, causing date-filtered queries to miss imported native SQLite rows.
  - **Dependencies:** None.
  - **Acceptance Criteria:**
    - Fix `turso-complete-migration.sql` (separate bootstrap vs safe incremental migrations without `DROP TABLE`) and ensure Prisma migrations safely backfill populated staging data.
    - Fix `no-explicit-any` in `scripts/run-turso-migration.ts` so `npm run lint` passes with 0 warnings.
    - Add a timestamp normalization check/migration script for any SQLite-to-libSQL imports and verify date-range queries work identically across adapters; test backup/restore on populated staging DB.

- [x] **P0.4.2 `[Validation]` `[Complexity: Medium]` Convert assessment script to strict CI assertions and add automated CI workflow**
  - **Source:** [scripts/validate-onboarding.ts:1-162](scripts/validate-onboarding.ts#L1-L162), [package.json:5-16](package.json#L5-L16), [docs/india-launch-review-2026-12-15.md:61,66,80](docs/india-launch-review-2026-12-15.md#L61)
  - **Issue:** No `test` script or `.github/workflows/` CI pipeline exists; `scripts/validate-onboarding.ts` exits `0` even when reproducing `OBSERVED GAP` defects.
  - **Dependencies:** None to start. Add each regression test alongside its fix and require a green suite before release.
  - **Acceptance Criteria:**
    - Add a standard `npm test` suite covering tenant isolation, RBAC, secret-free API responses, OAuth state/single-use/session binding, token encryption & refresh, sync pagination/metrics, report idempotency, and admin/protected route rendering.
    - Convert `OBSERVED GAP` checks in `scripts/validate-onboarding.ts` into fail-on-defect assertions.
    - Add CI workflow running `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` on PRs.

- [x] **P0.2.4 `[Validation]` `[Complexity: Medium]` Triage and remediate `npm audit` dependency vulnerabilities**
  - **Source:** [package.json](package.json), `package-lock.json`, [docs/india-launch-review-2026-12-15.md:62](docs/india-launch-review-2026-12-15.md#L62)
  - **Issue:** `npm audit --omit=dev` reported 17 affected packages (5 critical, 12 high), including the installed `next@15.5.9`, `next-auth`, `@auth/prisma-adapter` and `nodemailer` dependency trees.
  - **Dependencies:** CI test suite (P0.4.2) for safe upgrade regression testing.
  - **Acceptance Criteria:**
    - Produce a triage record distinguishing reachable production vulnerabilities from non-exploitable transitive items.
    - Upgrade affected production packages (including Next.js to a patched release), run `npm audit --omit=dev`, `npm run typecheck`, `npm run lint`, and `npm run build` with zero regressions.

- [x] **P0.3.4 `[Defect]` `[Complexity: Medium]` Migrate Google Ads integration off sunset `v18` and legacy developer-token requirement; verify Meta API version & scopes**
  - **Source:** [lib/integrations/google-ads.ts:5,87,118](lib/integrations/google-ads.ts#L5), [lib/integrations/meta.ts:3-4,21](lib/integrations/meta.ts#L3-L4), [lib/env.ts:18,31-32](lib/env.ts#L18), [docs/india-launch-review-2026-12-15.md:79](docs/india-launch-review-2026-12-15.md#L79), [docs/project-review-and-api-test-plan.md:54-95](docs/project-review-and-api-test-plan.md#L54-L95)
  - **Issue:**
    - `lib/integrations/google-ads.ts` hardcodes `v18` (sunset August 20, 2025) and throws if `GOOGLE_ADS_DEVELOPER_TOKEN` is missing (Google retired developer tokens on September 9, 2026 in favor of Cloud project Ads API access levels).
    - `lib/env.ts` defaults `META_API_VERSION` to `v19.0` and `META_SCOPES` to `ads_read,ads_management,business_management` even though only read reporting is implemented.
  - **Dependencies:** Operator Cloud Console / Meta Developer App configuration.
  - **Acceptance Criteria:**
    - Make `GOOGLE_ADS_API_VERSION` configurable with a currently supported version (e.g., `v25`), update request/response parsing if field casing/endpoints differ, and make `developer-token` header optional/removed per Google's Cloud project access model.
    - Default `META_SCOPES` to `ads_read` (requesting additional scopes only when features require them) and update `META_API_VERSION` to a supported Graph version.

- [x] **P0.3.2 `[Defect]` `[Complexity: Medium]` Implement session-bound, single-use OAuth state and safe callback error handling**
  - **Source:** [lib/integrations/oauth-state.ts:27-44](lib/integrations/oauth-state.ts#L27-L44), [app/api/integrations/google-ads/authorize/route.ts](app/api/integrations/google-ads/authorize/route.ts), [app/api/integrations/google-ads/callback/route.ts:9-40](app/api/integrations/google-ads/callback/route.ts#L9-L40), [app/api/integrations/meta/authorize/route.ts](app/api/integrations/meta/authorize/route.ts), [app/api/integrations/meta/callback/route.ts:6-37](app/api/integrations/meta/callback/route.ts#L6-L37)
  - **Issue:** Callbacks do not verify the current browser session (`auth()`) against `state.userId`, do not consume a one-time `nonce` (replayable until `exp`), and do not gracefully handle provider `error=access_denied` cancellations. Also validate `returnTo` strictly against open-redirect edge cases (e.g., `//evil.com`).
  - **Dependencies:** P0.4.1 for migration safety. Define the single-use state store here and reuse it in P0.3.3.
  - **Acceptance Criteria:**
    - Persist an `OAuthAttempt` record (`nonce`, `agencyId`, `initiatingUserId`, `provider`, `sessionBinding`, `expiresAt`, `consumedAt`, validated relative `returnTo`).
    - Callbacks verify active session matches `initiatingUserId` and agency membership, atomically mark `consumedAt` on first use, reject replays (`400`/`409`), and redirect cleanly with a status message on user cancellation without overwriting existing links.

- [x] **P1.2.1 `[Defect]` `[Complexity: Medium]` Remove invented/mock metrics and insights from live customer flows**
  - **Source:** [app/(protected)/dashboard/page.tsx:93-95,189-214,252-278](app/%28protected%29/dashboard/page.tsx#L93-L95), [app/(protected)/dashboard/analytics/page.tsx:31-121](app/%28protected%29/dashboard/analytics/page.tsx#L31-L121), [app/(protected)/dashboard/competitors/page.tsx:19-119](app/%28protected%29/dashboard/competitors/page.tsx#L19-L119), [lib/services/insight.ts:8-58,140-147](lib/services/insight.ts#L8-L58)
  - **Issue:**
    - `DashboardPage` shows `clientCount || 3`, `recentInsights.length || 6`, fake insights, and fake campaigns (`Brand Awareness ₹15,200`, `Retargeting 5.1x`) when an agency has zero data.
    - `AnalyticsPage` and `CompetitorsPage` render 100% hardcoded static arrays with interactive-looking buttons that do nothing (`dateRange` state does not reload data; "Start Tracking" has no handler).
    - `InsightService.generateForClient` saves random hardcoded `MOCK_INSIGHTS` even when `agency.aiEnabled === false`, when `CampaignMetric` has zero rows, or when all AI providers fail.
  - **Dependencies:** None (P1.1.2 for real Analytics data binding).
  - **Acceptance Criteria:**
    - Replace `clientCount || 3` and `recentInsights.length || 6` with real counts (`0`) and explicit empty states / onboarding CTAs.
    - Wire `AnalyticsPage` to real agency-scoped `CampaignMetric` queries (with working `dateRange` selector) and empty state when no synced data exists.
    - Gate/label any sample/demo mode explicitly behind a clear "Demo Mode (Sample Data)" banner/flag that consumes zero paid AI credits; suppress or gate `CompetitorsPage` until backed by real sourced research (P4.2).
    - Update `InsightService.generateForClient` to return a clear unavailable/insufficient-data error when `aiEnabled === false`, when metrics are empty, or when AI providers fail—never fabricating and persisting random mock insights.

- [x] **P1.1.1 `[Defect]` `[Complexity: Medium]` Fix Meta Insights collection (campaign level, pagination, conversion mapping, conversion value)**
  - **Source:** [lib/integrations/meta.ts:89-127](lib/integrations/meta.ts#L89-L127), [docs/india-launch-review-2026-12-15.md:67,84](docs/india-launch-review-2026-12-15.md#L67)
  - **Issue:** `fetchMetaInsights` omits `level=campaign`, never follows `paging.next`, sums *all* `row.actions` (`link_click`, `post_engagement`, `lead`, etc. became 62 conversions from 2 leads), and omits `action_values` / conversion revenue.
  - **Dependencies:** P0.3.3, P0.3.4.
  - **Acceptance Criteria:**
    - Pass `level=campaign` and follow Meta cursor pagination (`paging.next` / `after`) until exhausted.
    - Persist client-configured conversion action type(s) (e.g., `lead`, `offsite_conversion.fb_pixel_lead`, `purchase`) rather than summing overlapping `actions`; store `conversionValue` separately on `CampaignMetric`.
    - Unit tests with multi-page synthetic Meta responses verify exact spend, impressions, clicks, chosen conversion count, and conversion value.

- [x] **P1.1.2 `[Defect]` `[Complexity: Medium]` Fix ROAS, CPA, conversion value storage, and cross-platform attribution separation**
  - **Source:** [prisma/schema.prisma:124-140](prisma/schema.prisma#L124-L140), [lib/integrations/google-ads.ts:119-175](lib/integrations/google-ads.ts#L119-L175), [lib/services/analytics.ts:57-89,127-128](lib/services/analytics.ts#L57-L89), [docs/india-launch-review-2026-12-15.md:11,67,84](docs/india-launch-review-2026-12-15.md#L11)
  - **Issue:**
    - `CampaignMetric` has no `conversionValue` / `revenue` column and `google-ads.ts` does not query `metrics.conversions_value`.
    - `AnalyticsService.getTopCampaigns` calculates `roas = conversions / spend` (producing `0.01x` without a revenue input); `getAgencySummary` averages per-row `roas`/`cpa` ratios (`_avg`) instead of computing weighted ratios (`totalValue / totalSpend`, `totalSpend / totalConversions`).
  - **Dependencies:** P1.1.1.
  - **Acceptance Criteria:**
    - Add `conversionValue` (nullable `Decimal`) and optional `campaignName` / `currency` metadata to `CampaignMetric`; fetch `metrics.conversions_value` from Google Ads and `action_values` from Meta.
    - Compute period ROAS as `sum(conversionValue) / sum(spend)` (returning `null` / `"Unavailable"` when revenue is absent or unconfigured, e.g., lead-gen accounts) and CPA as `sum(spend) / sum(conversions)` (returning `null` when conversions = 0).
    - Keep Google and Meta attributed conversions separate in reports/summaries unless an explicit deduplicated source is configured; display clear attribution disclaimers.

- [x] **P1.1.3 `[Defect]` `[Complexity: Medium]` Support 30–90 day backfill, complete account-local periods, and sync freshness metadata**
  - **Source:** [lib/integrations/google-ads.ts:128](lib/integrations/google-ads.ts#L128), [lib/integrations/meta.ts:96](lib/integrations/meta.ts#L96), [lib/services/analytics.ts:39-44](lib/services/analytics.ts#L39-L44), [docs/india-launch-review-2026-12-15.md:11,84](docs/india-launch-review-2026-12-15.md#L11)
  - **Issue:** Both integrations hardcode `LAST_7_DAYS` / `last_7d`, so initial onboarding cannot populate previous-week or 30/90-day comparisons; `AnalyticsService` uses server UTC/local `new Date()` partial days rather than complete account-local days, and UI does not surface last successful sync timestamp or stale/failed accounts.
  - **Dependencies:** P0.3.3, P1.1.1, P1.1.2, P3.3.1 (queued backfill).
  - **Acceptance Criteria:**
    - Parameterize date ranges (`since`/`until`) in both integrations using complete account-local calendar days (excluding incomplete "today" unless explicitly requested) and run an initial 30–90 day backfill on link creation.
    - Track `lastSyncAt`, `lastSyncStatus`, and `lastSyncError` per account link and display stale/missing-data flags in dashboard and weekly reviews.

- [x] **P1.1.5 `[Planned Feature]` `[Complexity: Medium]` Support authorized Google Ads & Meta CSV / Google Sheets import as a Day-1 onboarding fallback**
  - **Source:** [docs/ai-product-and-operations.md](docs/ai-product-and-operations.md#platform-access-constraints-and-onboarding-fallback), [prisma/schema.prisma:124-140](prisma/schema.prisma#L124-L140)
  - **Issue:** Live Meta OAuth requires Business Verification + App Review (blocked for the founder's restricted personal ad account), and Google Ads OAuth/Basic approval creates onboarding friction for early pilots. Currently no CSV or Google Sheets ingestion path populates `CampaignMetric`.
  - **Dependencies:** P1.1.2 (for `conversionValue`, currency, and explicit conversion mapping).
  - **Acceptance Criteria:**
    - Support uploading native Google Ads and Meta Ads Manager daily campaign CSV exports (with explicit column mapping, date/timezone normalization, currency, and selected conversion event) into `CampaignMetric`, plus an optional read-only Google Sheets / Ads Script import template.
    - Mark imported rows with `sourceType` (`CSV_IMPORT` / `SHEETS_IMPORT`) and `lastSyncAt` so reports, AI assessments (P4.1), and copywriting (P4.4) work identically without waiting on Meta App Review or Google Basic access.

- [x] **P2.2 `[Defect]` `[Complexity: Medium]` Repair missing public routes (`/contact`, etc.) and replace unsubstantiated marketing claims**
  - **Source:** [app/page.tsx:20-25,66-88,90-141,177,461,491,518-528](app/page.tsx#L20-L25), [app/(auth)/login/page.tsx:35](app/%28auth%29/login/page.tsx#L35), [app/pricing/page.tsx](app/pricing/page.tsx), [docs/india-launch-review-2026-12-15.md:22,24,90-91](docs/india-launch-review-2026-12-15.md#L22)
  - **Issue:**
    - `/contact` (linked from landing page and login page) and footer links (`/integrations`, `/changelog`, `/about`, `/blog`, `/careers`) have no route handlers and return `404`.
    - Landing page publishes unsubstantiated claims (`500+ Agencies`, `₹50Cr+ Ad Spend`, `35% Avg. ROAS`, unverified testimonials) and outdated tier pricing/features that mismatch `/pricing`, `seed.ts`, and verified build capabilities (`"Start 14-Day Free Trial"` points straight to `/login` with no signup flow).
  - **Dependencies:** None for correcting claims or the pilot form. Use P2.1 for authoritative subscription prices.
  - **Acceptance Criteria:**
    - Implement `/contact` (pilot request / demo intake form with spam protection and email/DB persistence) and remove or implement all broken footer links so zero internal links return `404`.
    - Replace unsubstantiated metrics/testimonials with verifiable product copy, real signup or pilot request flow, and aligned pricing consistent with `PricingPlan`.

- [x] **P3.2.2 `[Planned Feature]` `[Complexity: Medium]` Add per-agency, per-user, and per-IP API rate limiting**
  - **Source:** [app/api/](app/api/)
  - **Issue:** No rate limiting exists on auth, sync triggers, AI generation, report preview/generation, or future MCP endpoints.
  - **Dependencies:** None (align store with deployment runtime—Redis/Upstash or DB-backed token bucket).
  - **Acceptance Criteria:**
    - Apply sliding-window / token-bucket rate limits on auth endpoints, expensive AI/sync endpoints, and MCP endpoints; return `429 Too Many Requests` with `Retry-After`.
    - Automated tests verify burst requests are throttled per tenant without affecting other agencies.

---

## Complexity Tier 3 — High (Cross-Cutting Architecture & New AI Workflows)
*Major data-model refactors, durable queues, billing, telemetry/quotas, and new AI product modules.*

- [x] **P0.3.5 `[Defect]` `[Complexity: High]` Fix on-demand token refresh, concurrency locking, error classification, and Meta expiry handling**
  - **Source:** [lib/services/sync.ts:14-28,99-143](lib/services/sync.ts#L14-L28), [app/api/cron/refresh-tokens/route.ts:25-65](app/api/cron/refresh-tokens/route.ts#L25-L65), [docs/client-onboarding-token-validation.md:49-69](docs/client-onboarding-token-validation.md#L49-L69)
  - **Issue:**
    - `SyncService` never checks `tokenExpiry` or refreshes expired Google tokens before querying, and `withRetry` blindly makes up to three attempts on the same authentication failure.
    - `refresh-tokens` calls `exchangeForLongLivedToken` on Meta tokens as if Meta supported indefinite Google-style refresh, ignores missing/non-expiring fields, and lacks per-authorization concurrency locks.
  - **Dependencies:** P0.3.1, P0.3.3.
  - **Acceptance Criteria:**
    - Refresh Google access tokens automatically before expiry (or once on `401`) using a per-authorization lock; preserve existing refresh token only for the same confirmed provider identity; mark revoked/invalid refresh grants `RECONNECT_REQUIRED`.
    - Retry only transient `429`/`5xx`/network failures with backoff; fail fast on `401`/`403` permission errors and surface `Access denied` / `Reconnect required` per link/authorization.
    - Inspect Meta token scopes/validity and `data_access_expires_at` / `expires_in` explicitly without claiming indefinite auto-renewal.

- [x] **P0.3.3 `[Planned Feature]` `[Complexity: High]` Refactor account model to agency-owned `ProviderAuthorization` + explicit `AdAccountLink` with disconnect/delete**
  - **Source:** [prisma/schema.prisma:100-122](prisma/schema.prisma#L100-L122), [lib/integrations/google-ads.ts:86-106](lib/integrations/google-ads.ts#L86-L106), [lib/integrations/meta.ts:62-78](lib/integrations/meta.ts#L62-L78), [docs/client-onboarding-token-validation.md:11-30,71-86](docs/client-onboarding-token-validation.md#L11-L30)
  - **Issue:** Both callbacks silently pick the first returned account (`resourceNames?.[0]` / `data.data?.[0]`), ignore Meta pagination, omit Google manager `login-customer-id` discovery (`customer_client`), couple one OAuth grant 1:1 to a single `Client`, omit account currency/timezone, and provide no disconnect/token-deletion controls.
  - **Dependencies:** P0.3.2, P0.3.4, P0.4.1.
  - **Acceptance Criteria:**
    - Add `ProviderAuthorization`, `AdAccountLink` (storing `externalAccountId`, `loginCustomerId` for Google, `accountName`, `currency`, `timezone`, `status`, `lastSyncAt`, `lastSyncError`), with a safe migration. Reuse the OAuth state store from P0.3.2.
    - Post-OAuth picker lists all accessible accounts (including Google MCC child accounts via `customer_client` and paginated Meta `/me/adaccounts`) and verifies user-submitted account IDs server-side against the authorization before linking.
    - Support disconnecting a single client link (without revoking shared staff authorization) and disconnecting/clearing a whole agency provider authorization (with clear warning about Google revocation scope).

- [x] **P1.3.2 `[Defect]` `[Complexity: High]` Make scheduled report delivery idempotent, recipient-configured, and approval-gated**
  - **Source:** [app/api/cron/generate-reports/route.ts:21-77](app/api/cron/generate-reports/route.ts#L21-L77), [prisma/schema.prisma:142-153](prisma/schema.prisma#L142-L153), [docs/india-launch-review-2026-12-15.md:11,65,86](docs/india-launch-review-2026-12-15.md#L11)
  - **Issue:**
    - `POST /api/cron/generate-reports` creates duplicate reports and sends duplicate emails every time it runs because `report.sentAt` is never updated and there is no unique delivery constraint per `(clientId, periodStart, periodEnd, recipient)`.
    - No client recipient list, agency white-label branding, or account-manager approval gate (`DRAFT` -> `APPROVED` -> `SENT`) exists; the job defaults to emailing an internal agency user.
    - No scheduler/cron trigger or pre-report sync+freshness sequence exists in the repo.
  - **Dependencies:** P0.2.3, P1.1.3, P1.3.1, P3.3.1 (queued sync/report pipeline).
  - **Acceptance Criteria:**
    - Add delivery tracking (unique key/record per client + normalized period + recipient, `status`, `sentAt`, `approvedById`, `approvedAt`, `error`) and configurable client recipients + agency branding.
    - Enforce pipeline order: token refresh -> metric sync -> freshness check (warn/block on stale/failed sources) -> generate `DRAFT` -> require manager approval (or explicit opt-in auto-send) -> idempotent email/PDF/share-link delivery.
    - Triggering the job twice for the same period sends at most 1 email per recipient and sets `sentAt`; email failures are logged, alerted, and retryable without duplicating already-sent recipients.

- [x] **P3.1.1 `[Planned Feature]` `[Complexity: High]` Add per-agency usage & operating-cost telemetry (AI, sync, research, email)**
  - **Source:** [lib/services/ai/index.ts:13-39](lib/services/ai/index.ts#L13-L39), [lib/services/insight.ts:124-137](lib/services/insight.ts#L124-L137), [lib/services/email.ts](lib/services/email.ts), [docs/india-launch-review-2026-12-15.md:40](docs/india-launch-review-2026-12-15.md#L40)
  - **Issue:** AI provider adapters do not record input/output token counts, latency, or estimated INR/USD cost; sync API calls, search/research fetches, and emails are unmeasured, preventing unit-economics tracking against the ₹1,499–₹3,499 price points.
  - **Dependencies:** None for instrumentation. Use the linked estimates as a starting point and reconcile against usage.
  - **Acceptance Criteria:**
    - Add a `UsageEvent` / cost-ledger table recording `agencyId`, `clientId`, `userId`, `workflowType` (sync, assessment, research, keyword_discovery, copywriting, mcp_tool, report_email), `provider`, `model`, `inputTokens`, `outputTokens`, `externalApiCalls`, `estimatedCostInr`, and `durationMs`.
    - Expose an `/admin` unit-economics summary (cost per active agency, cost per workflow, margin vs plan price) and trigger operator alerts when an agency crosses configurable monthly COGS thresholds.

- [x] **P3.1.2 `[Planned Feature]` `[Complexity: High]` Implement AI model routing, prompt/context budgeting, and response caching**
  - **Source:** [lib/services/ai/index.ts:13-39](lib/services/ai/index.ts#L13-L39), [lib/services/ai/prompts.ts](lib/services/ai/prompts.ts)
  - **Issue:** Currently `InsightService` iterates enabled `AIProvider` rows by `priority` with minimal prompts. Existing adapters set output caps, but there is no shared per-workflow token budget, caching or task-specific routing.
  - **Dependencies:** P3.1.1.
  - **Acceptance Criteria:**
    - Enforce `maxTokens`, request timeouts, and task-appropriate model tiers (lightweight models for copy variants/summaries vs deeper models for grounded campaign assessment).
    - Cache deterministic/recent identical research or keyword lookups per TTL to avoid duplicate paid API spend, with cache-hit telemetry.

- [x] **P3.2.1 `[Planned Feature]` `[Complexity: High]` Unify and enforce per-tenant plan quotas across all billable/expensive actions**
  - **Source:** [lib/services/pricing.ts:48-55](lib/services/pricing.ts#L48-L55), [app/api/clients/route.ts:42-48](app/api/clients/route.ts#L42-L48), [app/api/invitations/route.ts:63-77](app/api/invitations/route.ts#L63-L77), [app/api/insights/generate/route.ts:44-62](app/api/insights/generate/route.ts#L44-L62)
  - **Issue:** `PricingService.getPlanForAgency` falls back silently to `plans[0]` if no matching tier exists, returns `null` (unlimited) if `PricingPlan` is empty, enforces no limits on sync frequency, report count, research/keyword/copy jobs, or MCP calls, and counts `Insight` rows rather than weighted AI credits/cost.
  - **Dependencies:** P3.1.1. Start with manually assigned plans and integrate verified billing via P2.1 later.
  - **Acceptance Criteria:**
    - Define safe default fallback limits if DB plans are unseeded (fail closed rather than unlimited).
    - Enforce atomic quota checks/reservations (preventing concurrent request race bypasses) for: `clientLimit`, `userLimit` (seats + pending invites), `aiCredits` / monthly workflow units across insights, research, keywords, copywriting, and MCP invocations, plus `syncFrequency` / `reportLimit`.
    - Return structured `402`/`403`/`429` responses with remaining quota headers/UI indicators and an operator override mechanism for pilot/enterprise exceptions.

- [x] **P3.3.1 `[Planned Feature]` `[Complexity: High]` Move syncs, backfills, reports, emails, and AI/research jobs onto an asynchronous durable queue**
  - **Source:** [app/api/cron/generate-reports/route.ts:38-75](app/api/cron/generate-reports/route.ts#L38-L75), [app/api/sync/clients/[id]/route.ts:37](app/api/sync/clients/%5Bid%5D/route.ts#L37), [app/api/insights/generate/route.ts:64](app/api/insights/generate/route.ts#L64), [next.config.ts:28-33](next.config.ts#L28-L33)
  - **Issue:** All multi-client cron loops, ad API syncs (with retry sleeps), report generation, email sends, and AI calls execute synchronously inside Next.js HTTP handlers—vulnerable to serverless timeouts, lack of concurrency limits, duplicate runs, and zero job-status visibility.
  - **Dependencies:** P0.2.3 and P3.1.1 for secure metered dispatch. Wire in P0.3.5 and P1.3.2 as those handlers become available.
  - **Acceptance Criteria:**
    - Test the scheduler against the actual HTTP method. [Vercel Cron](https://vercel.com/docs/cron-jobs) sends GET. Both current cron handlers accept POST. Use a protected dispatcher or signed scheduled POST and validate one job per due account.
    - Introduce a `Job` / queue abstraction (e.g., durable DB-backed job table + worker/QStash/BullMQ compatible with chosen hosting) supporting job types: `SYNC_BACKFILL`, `SYNC_INCREMENTAL`, `TOKEN_REFRESH`, `GENERATE_REPORT`, `DELIVER_REPORT`, `AI_ASSESSMENT`, `SOURCED_RESEARCH`, `KEYWORD_DISCOVERY`, `AD_COPYWRITING`.
    - Guarantee idempotency keys, per-tenant & per-external-provider concurrency/rate limits, exponential backoff retries on transient errors, dead-letter state after max attempts, and observable job status/progress in UI and `/admin`.
    - HTTP trigger routes enqueue work and return `202 Accepted` with `jobId` (or fast poll/status endpoint) rather than holding long connections open.

- [x] **P2.1 `[Defect]` `[Complexity: High]` Fix Billing page runtime crash (`SessionProvider`) and remove fake checkout/invoices**
  - **Source:** [app/(protected)/dashboard/billing/page.tsx:5,11-98](app/%28protected%29/dashboard/billing/page.tsx#L5), [app/layout.tsx](app/layout.tsx), [app/(protected)/layout.tsx](app/%28protected%29/layout.tsx), [docs/india-launch-review-2026-12-15.md:69,90](docs/india-launch-review-2026-12-15.md#L69)
  - **Issue:** `BillingPage` calls `useSession()` without a `SessionProvider` anywhere in the component tree (causing a server rendering exception observed in production checks), hardcodes `currentPlan = "growth"`, displays static mock `invoices`, and simulates Razorpay checkout via `setTimeout`.
  - **Dependencies:** P0.1.2.
  - **Acceptance Criteria:**
    - Either provide `SessionProvider` cleanly or pass server-fetched `session` / agency subscription state via a Server Component wrapper; `/dashboard/billing` renders HTTP 200 with zero SSR/hydration errors.
    - During manual pilots: remove simulated checkout and fake invoice/usage numbers; show real `agency.plan`, real usage counts, and a manual pilot/invoice status view.
    - For self-service launch: integrate real Razorpay/Cashfree server-side order creation, signature & webhook verification, subscription lifecycle (`active`, `past_due`, `cancelled`), GST-compliant invoice records, and one authoritative `PricingPlan` source of truth across landing, `/pricing`, `/dashboard/billing`, and quota checks.

- [x] **P2.3 `[Validation]` `[Complexity: High]` Align Privacy, Security, Terms, and Indian regulatory/data-deletion obligations**
  - **Source:** [app/privacy/page.tsx:83-92,130-136](app/privacy/page.tsx#L83-L92), [app/security/page.tsx:31-76](app/security/page.tsx#L31-L76), [app/terms/page.tsx](app/terms/page.tsx), [docs/india-launch-review-2026-12-15.md:91](docs/india-launch-review-2026-12-15.md#L91)
  - **Issue:** Privacy and Security pages promise capabilities not yet implemented in code (e.g., 30-day post-disconnect data purge, full audit logs, export in portable format, encryption backups, DPDP Act 2023 workflows, Cashfree/Razorpay processing, GST invoicing).
  - **Dependencies:** P0.2, P0.3.3, P2.1.
  - **Acceptance Criteria:**
    - Implement account/client data export, disconnect deletion job (30-day purge or immediate delete option), and audit log recording for auth/OAuth/billing/admin mutations.
    - Reconcile `app/privacy`, `app/security`, and `app/terms` with the exact deployed infrastructure, sub-processors (AI/DB/email/payment), retention windows, and Indian DPDP/GST invoicing obligations.

- [x] **P4.1.1 `[Planned Feature]` `[Complexity: High]` Build grounded AI campaign assessment & recommendation engine with human approval workflow**
  - **Source:** [lib/services/insight.ts](lib/services/insight.ts), [lib/services/ai/prompts.ts](lib/services/ai/prompts.ts), [prisma/schema.prisma:155-167](prisma/schema.prisma#L155-L167), [app/(protected)/dashboard/insights/page.tsx](app/%28protected%29/dashboard/insights/page.tsx)
  - **Issue:** Existing `InsightService` sends only a 1-line aggregate string (`Spend X, impressions Y, clicks Z, conversions W`), ignores campaign/platform breakdowns, date trends, conversion definitions, and account goals, and lacks structured evidence citations or human-review context.
  - **Dependencies:** P1.1.2, P1.1.3, P1.2.1, P3.1.1, P3.3.1.
  - **Acceptance Criteria:**
    - Pass structured, deterministic period-over-period campaign metrics (spend pacing, CTR, CPC, CPA, ROAS where revenue exists, platform-separated conversions, and data-freshness flags) to the AI assessment prompt.
    - Require structured JSON output containing: `diagnosis`, `evidenceMetrics` (exact numbers/dates matching DB rows), `recommendedActions` (budget/targeting/creative/bidding), `confidence`, `expectedImpact`, and `caveats` (e.g., insufficient sample size).
    - Refuse/suppress assessment when data is missing/stale or below minimum threshold; render recommendations in `PENDING` -> `APPROVED` / `IN_PROGRESS` / `RESOLVED` / `DISMISSED` agency review queue with manager notes and audit trail (no unapproved autonomous ad edits).

- [x] **P4.4.1 `[Planned Feature]` `[Complexity: High]` Build channel-compliant AI ad copywriting studio (Google Ads & Meta) with brand context and approval**
  - **Source:** None in repo (new workflow; extends `lib/services/ai/`).
  - **Issue:** No ad copy generation, channel format validation, brand-voice configuration, or approval/export workflow exists.
  - **Dependencies:** P3.1.1 and P3.2.1 for metered drafts. Accept a manual brief first. P4.1–P4.3 provide optional context.
  - **Acceptance Criteria:**
    - Add `AdCopyDraft` / `BrandVoiceProfile` models scoped to `agencyId` and `clientId`, capturing offer, target audience, landing-page/research context, target keywords, tone, and compliance guardrails.
    - Generate channel-specific structured variants enforcing platform constraints (e.g., Google RSA: up to 15 headlines <= 30 chars, up to 4 descriptions <= 90 chars; Meta: primary text, headline, description, CTA options) with automated character-count and prohibited-claim validation.
    - Track draft lifecycle (`DRAFT` -> `REVIEWED` -> `APPROVED` -> `EXPORTED`) with side-by-side comparison and CSV/shareable export; keep all publishing manual/approved (never auto-publish to ad platforms without explicit future `ads_management` scope & approval gate).

- [x] **P4.2.1 `[Planned Feature]` `[Complexity: High]` Implement sourced market, audience & competitor research workflow with verifiable citations**
  - **Source:** [app/(protected)/dashboard/competitors/page.tsx](app/%28protected%29/dashboard/competitors/page.tsx) (currently static demo)
  - **Issue:** Competitor/market intelligence page currently renders hardcoded fictional data (`CompetitorA Digital`, `MarketPro Agency`) with zero backend service, storage, or source provenance.
  - **Dependencies:** P1.2.1, P3.1.1, P3.2.1, P3.3.1.
  - **Acceptance Criteria:**
    - Add persistence models (`ResearchBrief`, `ResearchSource`) scoped to `agencyId` and `clientId`.
    - Support sanctioned, policy-compliant research inputs (e.g., official Ad Library / Transparency Center links, user-supplied competitor/landing-page URLs, or configured search/research provider / MCP connectors) with SSRF protection (block private/loopback/metadata IPs, enforce allowlisted schemes and response limits).
    - Every research claim/finding stored and displayed must attach an explicit `sourceUrl`, `sourceTitle`, `retrievedAt` timestamp, and quoted/observed snippet; uncited claims are rejected or flagged as unverified hypotheses.
    - Replace static data on `/dashboard/competitors` (or new Research view) with real client-scoped research runs and empty states.

---

## Complexity Tier 4 — Very High (MCP Ecosystem, Load Testing & External Gates)
*Bidirectional MCP protocol, Keyword Planner integration, staging load tests, live provider approvals, and 3-agency pilot.*

- [x] **P4.3.1 `[Planned Feature]` `[Complexity: Very High]` Implement keyword & search-term discovery backed by Google Ads data and structured clustering**
  - **Source:** [lib/integrations/google-ads.ts](lib/integrations/google-ads.ts), [app/(protected)/dashboard/competitors/page.tsx:25,85-87](app/%28protected%29/dashboard/competitors/page.tsx#L25)
  - **Issue:** No Google Ads search-term performance query, Keyword Planner integration, negative-keyword mining, or keyword storage/clustering exists.
  - **Dependencies:** P0.3.3, P0.3.4, P0.3.6, P3.1.1, P3.3.1.
  - **Acceptance Criteria:**
    - Offer redacted CSV import with source, language, geography and date metadata. [Google Explorer access](https://developers.google.com/google-ads/api/docs/api-policy/access-levels) excludes planning. Verify Basic or Standard access and applicable permitted use, enforce [per-customer quotas](https://developers.google.com/google-ads/api/docs/best-practices/quotas), and show a clear import fallback when planning is unavailable.
    - Add Google Ads search-term reporting (`search_term_view`) for connected accounts to surface high-converting terms and wasted-spend negative-keyword candidates from actual account history.
    - Add Keyword Discovery workflow (using Google Ads Keyword Plan Idea Service where account access permits, supplemented by structured AI clustering/intent grouping) storing `KeywordIdea` / `KeywordCluster` records (`keyword`, `intent`, `matchTypeSuggestion`, `metricsSource`, `volumeRange`/`cpcRange` when API-provided vs `"Unavailable"` when estimated).
    - Clearly distinguish real Google Ads API metrics from AI-suggested expansion terms; support CSV export and feeding clusters into Ad Copywriting (P4.4).

- [x] **P4.5.1 `[Planned Feature]` `[Complexity: Very High]` Expose SuperAdverts as a tenant-isolated MCP Server for external AI tools**
  - **Source:** None in repo (new `/api/mcp` or dedicated MCP transport endpoint + auth/token models).
  - **Issue:** External AI assistants/agents (Claude, Cursor, ChatGPT, custom agency agents) cannot connect to SuperAdverts via Model Context Protocol to inspect client campaigns or invoke workflows.
  - **Dependencies:** P0.1, P0.2.1, P0.3.1, P3.1.1, P3.2.1, P3.2.2 and verified P1 metrics for read access. Add P4 tools individually after validation.
  - **Acceptance Criteria:**
    - Use Streamable HTTP and [MCP authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization). Require audience-validated, expiring, revocable grants scoped to an agency, selected clients and allowed tools. Use separate downstream credentials.
    - Expose read/draft MCP tools & resources strictly scoped to the token's `agencyId` (e.g., `list_clients`, `get_campaign_metrics`, `get_sync_status`, `run_campaign_assessment`, `list_research_briefs`, `discover_keywords`, `draft_ad_copy`)—never exposing ad OAuth tokens, AI provider keys, or other agencies' data, and never performing unapproved live ad-platform mutations.
    - Enforce tenant quotas (`aiCredits`, rate limits) and log every MCP tool invocation in usage/audit logs.
    - Automated integration tests verify an MCP client can discover tools, read scoped metrics, trigger a draft assessment, and receives no cross-agency data and loses access on revocation.

- [x] **P4.5.2 `[Planned Feature]` `[Complexity: Very High]` Implement SuperAdverts MCP Client / Connector Hub so SuperAdverts workflows can use external MCP servers**
  - **Source:** None in repo (new `McpConnection` model, encrypted config, client runtime, and admin/agency UI).
  - **Issue:** SuperAdverts cannot connect to external MCP servers (e.g., GA4, CRM/lead spreadsheets, Notion, Slack, external research/SEO tools) to enrich assessments, research, keyword discovery, or copywriting.
  - **Dependencies:** P0.2.1, P3.1.1, P3.2.2, P3.3.1.
  - **Acceptance Criteria:**
    - Add `McpConnection` model scoped to `agencyId` (encrypted auth headers/tokens at rest via `lib/security/encryption.ts`, server URL, transport type, enabled tool allowlist, health/last-checked status).
    - Enforce SSRF protection on MCP server URLs, strict per-call timeouts, payload size limits, tool allowlists, and explicit human confirmation for any external write/side-effecting MCP tool.
    - Integrate approved read-only external MCP tools into SuperAdverts research, assessment (e.g., pulling agency qualified-lead counts from CRM/Sheets alongside ad spend), and copywriting workflows with source attribution and usage logging.
    - Automated tests verify credential encryption, SSRF rejection (localhost/private IP blocks), tool allowlist enforcement, and clean degradation when an external MCP server is unreachable or times out.

- [x] **P3.4.1 `[Validation]` `[Complexity: Very High]` Build and run multi-tenant load, concurrency, and failure-injection test suite**
  - **Source:** [docs/india-launch-review-2026-12-15.md:55,91](docs/india-launch-review-2026-12-15.md#L55)
  - **Issue:** The [local analytics benchmark](docs/ai-product-and-operations.md#local-performance-check) covers synthetic SQLite service calls. Hosted API concurrency, queue backpressure and Turso contention remain unverified.
  - **Dependencies:** P3.1.1, P3.2.1, P3.2.2, P3.3.1.
  - **Acceptance Criteria:**
    - Create reproducible load-test scripts (targeting local production build + staging Turso/libSQL and mocked upstream Google/Meta/AI endpoints with realistic latency and `429`/`5xx` fault injection).
    - Validate target agency/client concurrency scenarios from the workload notes: measure p50/p95/p99 API latency, queue drain time, DB lock/contention error rate, memory/CPU ceiling, and cost per 1,000 jobs.
    - Verify zero cross-tenant data leakage, zero duplicate report deliveries, and clean backpressure/recovery under simulated upstream rate limits.

- [ ] **P0.3.6 `[Validation]` `[Complexity: Very High]` Execute live provider onboarding & sandbox acceptance gates**
  - **Source:** [docs/client-onboarding-token-validation.md:113-129](docs/client-onboarding-token-validation.md#L113-L129), [docs/project-review-and-api-test-plan.md:96-104](docs/project-review-and-api-test-plan.md#L96-L104), [docs/setup-guide.md](docs/setup-guide.md), [docs/ai-product-and-operations.md](docs/ai-product-and-operations.md#platform-access-constraints-and-onboarding-fallback)
  - **Done so far:** [docs/setup-guide.md](docs/setup-guide.md) updated to the post–Sep 2026 Cloud-project Ads API model, entity-owned Meta Business Portfolio setup, and Day-1 CSV/Sheets onboarding; Vercel canonical origin (`https://www.superadverts.in`) fixed; automated onboarding harness (`scripts/validate-onboarding.ts`) passing.
  - **Still pending (external/account-gated):**
    - Confirm `GOOGLE_REDIRECT_URI` and `META_REDIRECT_URI` in Vercel Production match your registered `https://www.superadverts.in/api/integrations/.../callback` URIs in Google Cloud / Meta App settings.
    - Complete Google Cloud Console OAuth sensitive-scope verification (`https://www.googleapis.com/auth/adwords`) and Google Ads API Explorer/Basic access approval.
    - Complete Meta Business Verification + `ads_read` Advanced Access App Review under a verified legal entity's Meta Business Portfolio with an unbanned Business Admin (founder's personal Meta Ad Manager account is restricted/banned).
    - Execute and pass all 10 live gates in [docs/client-onboarding-token-validation.md:115-126](docs/client-onboarding-token-validation.md#L115-L126) against real authorized Google (advertiser + MCC) and Meta accounts.

- [ ] **P1.1.4 `[Validation]` `[Complexity: Very High]` Reconcile at least 7 complete days against native Google Ads and Meta Ads Manager exports**
  - **Source:** [docs/india-launch-review-2026-12-15.md:46,84](docs/india-launch-review-2026-12-15.md#L46), [docs/project-review-and-api-test-plan.md:101](docs/project-review-and-api-test-plan.md#L101)
  - **Done so far:** Built and tested [scripts/reconcile-7day-exports.ts](scripts/reconcile-7day-exports.ts) + [tests/reconcile-7day.test.ts](tests/reconcile-7day.test.ts) (supports DB vs native CSV and CSV vs CSV, enforces 7+ consecutive days, checks spend/impressions/clicks/conversions/conversion value/currency, strips summary rows, emits Markdown & JSON reports).
  - **Still pending (live data-gated):**
    - Run `scripts/reconcile-7day-exports.ts` on an authorized active-spend account's real 7+ consecutive day native Google Ads & Meta Ads Manager CSV exports (matching timezone, currency, conversion event, and attribution window).
    - Resolve any real-account variances and archive a `PASS (100% Match)` report for both platforms.

- [ ] **P4.6.1 `[Validation]` `[Complexity: Very High]` Test the campaign assistant with three paying agencies**
  - **Source:** [Pilot offer and product evaluation](docs/ai-product-and-operations.md#first-product-to-sell).
  - **Done so far:** Live production app QA'd on `https://www.superadverts.in/` (removed production demo credentials, added `/pricing` pilot tiers); created [docs/pilot-agency-playbook.md](docs/pilot-agency-playbook.md) and [docs/pilot-agency-tracker.csv](docs/pilot-agency-tracker.csv).
  - **Still pending (pilot execution-gated):**
    - Onboard 3 paying Indian agencies (using Day-1 CSV/Sheets exports or live OAuth once `P0.3.6` + `P1.1.4` pass).
    - Complete 4 weekly review cycles per agency and log source accuracy, time saved, experiments approved & tested, support minutes, AI cost (INR), and actual renewals in [docs/pilot-agency-tracker.csv](docs/pilot-agency-tracker.csv).
    - Hit go/no-go target: at least **2 of 3 full-price renewals**.
