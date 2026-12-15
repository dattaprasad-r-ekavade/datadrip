# SuperAdverts · India launch review

15 December 2026 · Working tree based on `2aea7b7` · Independent local checks and public pricing research

**Decision — Hold public launch. Start customer discovery now.** The application has a useful agency management foundation. The product that customers would be paying for, trustworthy recurring Google and Meta reporting, failed several independent checks. Do not connect outside customer accounts until the first release gates below pass. No evidence of paid retention, acquisition cost or measured time savings was available for this review.

## Who could buy it

Start with owners of Indian performance agencies managing 5–15 lead-generation clients on Google and Meta, especially teams manually preparing a recurring spreadsheet or slide deck for WhatsApp. One sale can replace the same repetitive task across many clients. A business operating only one ad account gains less from the existing multi-client design. Defer ecommerce profitability claims until orders, refunds and attribution can be reconciled.

Offer a short, agency-branded weekly review. Show spend versus budget, agreed lead events, cost per lead, changes versus the previous complete week, and accounts with missing or stale data. Require the account manager to approve the numbers and add context before sharing a link or PDF. Test whether adding qualified-lead counts from the agency's own spreadsheet materially improves renewals. Keep each platform's attributed leads separate unless there is a reliable deduplication method. This is a proposed product direction, and several pieces still need building.

[FICCI–EY's March 2026 release](https://www.ey.com/en_in/newsroom/2026/03/india-s-media-and-entertainment-sector-grew-9-percent-to-inr-2-point-78-trillion-in-2025-driven-by-digital-and-live-experiences-ficci-ey-report) puts India's 2025 digital advertising revenue at ₹94,700 crore, up 26%, including ₹36,300 crore from SMEs and long-tail advertisers. This supports the existence of a large advertiser base. The number of agencies willing to buy reporting software remains unknown. The earlier internal estimate of 100 paying agencies at ₹5,000 each in year one has no acquisition or retention evidence behind it.

### What an agency can buy instead

| Published offer | Monthly price | What it means for SuperAdverts |
| --- | --- | --- |
| [ReportFlow](https://www.getreportflow.org/) | ₹999 for 5 clients, ₹2,499 for 15 | Promotes Google, Meta, analytics, PDF, AI summaries and WhatsApp sharing. |
| [MetricPilot](https://metricpilot.in/) | ₹1,499 for 10, ₹3,999 for 50 | Promotes branded reporting, Google, Meta, GA4 and WhatsApp. |
| [AgencyAnalytics](https://agencyanalytics.com/pricing) | US$20 per client billed annually | Offers broader integrations, reporting, alerts and AI. |
| SuperAdverts landing page | ₹2,999 for 5, ₹7,999 for 15, ₹14,999 for 50 | Starter advertises Google only. The more expensive tiers promise capabilities beyond the verified build. |

These are published offers. Competitor service quality, sales and actual prices paid were not independently tested. The local comparisons matter more than the USD price. At five clients the proposed Starter price is about three times ReportFlow's. An agency with ten clients would need the listed ₹7,999 Growth tier for both channels, over five times MetricPilot's ten-client offer. INR, AI and WhatsApp alone give buyers little reason to switch. Compare against the team's existing spreadsheets and native ad dashboards in every sales call.

### Price and revenue experiments

Test ₹1,499/month for up to ten clients with both channels, review and branded sharing. Offer ₹3,499/month for up to 20 with additional workflow value such as approvals, budget exceptions and priority setup. These are hypotheses. Start with one paid offer and add the second only if teams request it. At a staff cost of ₹500/hour, saving three hours per month roughly covers ₹1,499. Ask each buyer for their own numbers.

A hypothetical 75% / 25% mix produces ₹1,999 average monthly revenue per paying agency. Starting from zero, assume a full month billed on signup and 3% monthly attrition on prior customers. Active agencies each month equal the prior count × 0.97 plus new paid agencies. Fractional expected counts are rounded for display. Amounts exclude GST, discounts, refunds and all costs.

| New paying agencies every month | Active at month 12 | Month 12 recurring revenue | First 12 months of billings | Annualized at month 12 |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 20 | ₹40,801 | ₹2.80 lakh | ₹4.90 lakh |
| 4 | 41 | ₹81,601 | ₹5.60 lakh | ₹9.79 lakh |
| 8 | 82 | ₹1,63,202 | ₹11.20 lakh | ₹19.58 lakh |

At ₹1,999, crossing ₹1 lakh in monthly recurring revenue requires 51 active agencies. At ₹1,499 alone it takes 67. At a hypothetical 20% qualified-demo-to-paid conversion, four wins take 20 qualified demos a month. With 50 customers and 3% monthly churn, expect to replace 1–2 customers per month just to stay level.

**Cost sensitivity.** Assume ₹300 variable infrastructure, AI, payment and delivery cost per agency per month, ₹500 per hour of support work and ₹25,000 fixed monthly costs. Thirty minutes of support leaves ₹1,449 per customer before fixed costs and acquisition. Covering ₹25,000 takes 18 customers, or 52 including another ₹50,000 for owner pay. Two support hours leave ₹699, moving those thresholds to 36 and 108. These are illustrative operating assumptions, not vendor quotes or profit forecasts. Measure actual support and acquisition effort before offering unlimited usage.

### How to decide whether to continue

1. Interview 10 agency owners. Watch at least three produce last week's report. Record hours, client count, sources, disputed numbers, current tools and who can approve payment.
2. Show a clearly labelled sample using synthetic data or an authorized, redacted export. Ask for three paid, manually invoiced pilots. Be explicit about which work is manual. Start with a separate assisted service while software access remains closed.
3. Over four weekly cycles, compare the same accounts, dates, timezone and conversion definitions to native exports. Track report preparation time, corrections, reports actually sent, recurring support and paid renewals.
4. Suggested continuation criteria are three paid pilots, at least two full-price renewals, median savings of at least four hours per agency per month, no unexplained discrepancies on sent reports, and at most 30 minutes of recurring support per agency per month after onboarding. If buyers only want a cheap PDF or decline to renew, revisit the offer before adding integrations or AI providers.

## Technical assessment

The code is worth retaining. The Next.js app separates many services from route handlers, has a meaningful Prisma data model, and uses signed OAuth state, password hashing, encrypted token storage, schema validation and unique daily campaign keys. The checks below show that several pieces work individually. The weakest areas are the interfaces between them, inconsistent permissions, sample data in live flows and the absence of automated release checks.

### Checks actually run

Tests used a clean temporary copy, Node 24.22.2, npm 10.9.9, Next.js 15.5.9, a fresh install from the lockfile, random test secrets, local databases, simulated provider responses, an HTTP client against the production build and a loopback SMTP receiver. The current working tree included four pre-existing untracked review and migration files. No production database, customer ad credentials, live payment, external email, ad spend or live AI call was used. No interactive browser, load, penetration or disaster-recovery testing was performed.

| Check | Observed result |
| --- | --- |
| Install, schema, compilation | `npm ci` succeeded with peer warnings. Prisma validation and both migrations passed on a blank SQLite database. No schema difference remained. Typecheck and production build passed. |
| Existing database upgrade | With one existing pricing plan the second migration failed on the required tier column. The standalone Turso SQL drops the pricing table. Do not rerun it against populated data. |
| Quality checks | `npm run lint` failed the zero-warning threshold on two explicit `any` warnings in the untracked migration script, lines 105 and 136. No standard test script or tracked CI workflow found. |
| Package audit | `npm audit --omit=dev` reported 17 affected packages, 5 critical and 12 high. Includes direct and transitive findings. This is a dependency inventory, not 17 proven exploitable paths. Triage the actual runtime tree and upgrade with regression tests. See [npm audit](https://docs.npmjs.com/cli/v10/commands/npm-audit/) and [Next.js support](https://nextjs.org/support-policy). |
| Login and roles | Local production auth failed with `UntrustedHost` using only the documented `NEXTAUTH_URL`. Setting `AUTH_URL` to the local origin enabled login. Verify the actual hosting setup separately against [Auth.js deployment guidance](https://authjs.dev/getting-started/deployment). Anonymous client access returned 401. Admin, super admin and invited member sessions worked. |
| Agency management | Creating and listing a client succeeded. A configured one-client cap blocked a second creation. A second agency saw an empty list and received 403 for the first agency's client detail, report preview and report creation. These are targeted checks only. |
| Email and invitations | Invite creation, local SMTP receipt, acceptance and member login worked. Triggering the weekly job twice generated two emails to the agency admin for the same client, with zero reports marked sent. |
| Ad onboarding | The existing isolated validator reported five passing checks and seven observed gaps. It exits successfully when it reproduces known defects. Direct token encryption/decryption, signature and expiry checks and the refresh helper worked. Sync used encrypted credentials, retried a rejected Google call three times and skipped refreshing an expired token. |
| Synthetic campaign sync | Two successful mock syncs left two unique rows. Google cost conversion and the ₹750 combined spend were correct. A Meta fixture of 2 leads, 50 link clicks and 10 engagements became **62 conversions**, and the second page was never requested. Google showed 0.01× ROAS for five conversions on ₹500 despite no revenue input. |
| Reporting and data | Manual creation, listing and HTML preview worked through HTTP. A 30-day report called itself weekly and described seven days. The create response lacked the client object present in the list response. A fresh dashboard showed a sample campaign. An agency with AI off and zero data could still save a random recommendation. |
| Production rendering | A valid super admin could list agencies via API but both admin pages tested redirected to the dashboard. Billing returned HTTP 200 with a server rendering exception. Other dashboard routes tested returned HTTP 200 without that error. The contact path returned 404. |
| Database adapters | The production libSQL adapter worked against a local file when used for both reads and writes. Date-filtered reports missed native SQLite fixtures with integer timestamps when read through libSQL, which wrote text timestamps. Check and normalize any existing data imports. Remote Turso was not exercised. |

## Release gates and code evidence

### Before any external customer account connects

1. **Protect each agency's data.** The [insight status handler](D:/datadrip/app/api/insights/route.ts:57) writes before checking agency ownership. Make the database write conditional on ownership and test that denied operations leave the database unchanged. The [agency update route](D:/datadrip/app/api/agencies/%5Bid%5D/route.ts:49) accepts plan changes without a billing-authority check. Limit plan changes to the authorized billing process or a platform admin. Review member access across all mutations.
2. **Keep secrets out of responses.** The [client detail service](D:/datadrip/lib/services/client.ts:33) includes account credential fields. The nested fields currently contain ciphertext. Restrict responses to explicit safe columns before changing how credentials are read. Apply the same principle to [invitation listings](D:/datadrip/app/api/invitations/route.ts:23), [role update responses](D:/datadrip/app/api/team/route.ts:77) and [AI provider listings](D:/datadrip/lib/services/ai-provider.ts:26). Git tracks a development database with one super-admin row and a password hash. Remove it from version control, review historical exposure and rotate any reused credentials. Keep the demo seed out of production. Escape client names in [HTML reports](D:/datadrip/lib/reports/template.ts:59). Require valid job secrets, limit login attempts and resolve the package findings.
3. **Fix account connection and refresh.** [Sync](D:/datadrip/lib/services/sync.ts:35) loads nested accounts, while [decryption](D:/datadrip/lib/prisma.ts:124) works on the directly queried model. Fetch usable credentials inside a server-only service, refresh before expiry, retry transient failures only and surface reconnect requirements. Bind the callback to the initiating session and consume state once. Add explicit advertiser selection for both channels, Google manager context, account currency and timezone, disconnect and token deletion.
4. **Prove platform access.** [Google integration](D:/datadrip/lib/integrations/google-ads.ts:5) calls v18, which [Google shut down on 20 August 2025](https://ads-developers.googleblog.com/2025/07/google-ads-api-v18-sunset-reminder.html). Move to a [supported version](https://developers.google.com/google-ads/api/docs/sunset-dates) and remove the hard requirement for a legacy developer token. [Google's migration guidance](https://developers.google.com/google-ads/api/docs/api-policy/developer-token) puts access on the Cloud project. Verify the project's access on a real authorized advertiser. Confirm a supported Meta version and the minimum read permission with [Meta's access guidance](https://www.postman.com/meta/facebook-marketing-api/collection/0zr4mes/facebook-marketing-api-mapi). External advertiser access needs separate approval. No provider approval was established here.
5. **Make deployment repeatable.** Document the production auth origin. Align role mapping in [middleware](D:/datadrip/middleware.ts:32) and [shared auth config](D:/datadrip/auth.config.ts:13) with the server session. Backfill tiers in the [upgrade migration](D:/datadrip/prisma/migrations/20260108162310_add_invitations_and_pricing_tier/migration.sql:41) and replace the destructive [Turso bootstrap](D:/datadrip/turso-complete-migration.sql:220) for upgrades. Test restore and migration with populated staging data. Add automated tenant, role, OAuth, sync and rendering tests in CI.

### Before a customer relies on the numbers

6. **Reconcile metrics.** Request campaign-level paginated [Meta results](D:/datadrip/lib/integrations/meta.ts:122), explicitly map the chosen conversion type and retain conversion value. Replace the [ROAS calculation](D:/datadrip/lib/services/analytics.ts:127) with total attributed value divided by spend. Calculate cost per acquisition from total spend divided by the agreed conversion count. Missing value should display as unavailable. Backfill enough history for comparisons, use complete account-local periods and show the last successful sync. Require at least seven complete days matching native exports and investigate every discrepancy before sending.
7. **Remove invented customer outcomes.** Isolate [dashboard fallbacks](D:/datadrip/app/%28protected%29/dashboard/page.tsx:93), [static analytics](D:/datadrip/app/%28protected%29/dashboard/analytics/page.tsx:31), competitor examples and [random insights](D:/datadrip/lib/services/insight.ts:142) in a labelled demo. Suppress AI output when disabled, unavailable or unsupported by evidence. Ensure demos consume no paid credits.
8. **Make reports reliable.** Return the same shape on create and list or refetch before the [report page](D:/datadrip/app/%28protected%29/dashboard/reports/page.tsx:146) reads the client name. Correct [period labels](D:/datadrip/lib/services/report.ts:51). Require a chosen recipient and agency approval. The [job](D:/datadrip/app/api/cron/generate-reports/route.ts:43) selects an agency user. No scheduler or automatic metric sync was found in the repository. Schedule refresh, sync, freshness checks and approved delivery in order. Use a unique delivery record per client, period and recipient, record outcomes, alert on failures and verify retries cannot send twice.

### Before a public self-service launch

9. **Close the purchase and onboarding path.** [Billing](D:/datadrip/app/%28protected%29/dashboard/billing/page.tsx:72) calls a session hook without a provider, hardcodes Growth and invoice history, and simulates payment success. Hide it during manual pilots. For self-service, verify payment events server-side, reconcile upgrades, failed renewals and cancellations, issue real invoices and enforce one authoritative plan definition. Replace the [free trial link](D:/datadrip/app/page.tsx:177) with a working signup or pilot request. Repair contact and recovery paths.
10. **Make customer promises verifiable.** Remove or substantiate the [500+ agencies, spend, ROAS and testimonial claims](D:/datadrip/app/page.tsx:20). Align privacy and security pages with the deployed system. Verify data retention, deletion, backups, incident handling, logging, vendor processing and applicable Indian privacy and invoicing obligations before publishing claims. Test real devices, hosted jobs, monitoring and production-like load separately.

**Bottom line.** Preserve the agency and reporting foundation. Spend the next engineering effort on data boundaries, reliable account sync and proof that one report is correct. Spend the next sales effort on getting three owners to pay for a manually reviewed version of that report.
