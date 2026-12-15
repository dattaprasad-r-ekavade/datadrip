# SuperAdverts · AI campaign assistant and operating plan

15 December 2026 · Proposed product and planning estimates for India · [Engineering checklist](../TASKLIST.md) · [Interactive monthly cost calculator](operating-cost-calculator.html)

## Proposed buyer pitch

> SuperAdverts helps Indian agencies decide what to test next across Google and Meta Ads. See which campaigns need attention, check the numbers behind each recommendation, research the market, discover keywords and draft ads in your client's voice. Review the work with your team or your preferred AI assistant before anything goes live.

Use this as a product direction. For outreach today, offer a **manually reviewed campaign assessment from an authorized export** and a pilot invitation. Keep the stronger claims off the live site until each feature has passed the checks below.

### First product to sell

Focus on performance agencies managing 5–15 lead-generation accounts. Begin each day with the accounts that need attention. Give account managers a short list of changes worth testing, show the evidence and revisit the outcome in the next review. The record of each decision and its outcome gives the agency a reason to come back. Keep recurring reports as a deliverable.

**Illustrative weekly review.** A Pune training business spends ₹20,000 in each of two complete weeks. Its recorded leads rise from 40 to 50. Cost per lead falls from ₹500 to ₹400. The CRM shows qualified leads falling from 12 to 8, so cost per qualified lead rises from ₹1,667 to ₹2,500. Show the discrepancy before suggesting higher spend. Check lead maturity, missing CRM matches and location targeting. If search terms support the hypothesis, propose a negative-keyword shortlist and two ads that clarify eligibility. Assign a reviewer and compare qualified cost after another sufficiently mature period. An observed change alone cannot establish what caused it.

| Workflow | Minimum useful result | What to validate |
| --- | --- | --- |
| Campaign assessment | Compare two complete account-local periods against a client goal. Calculate spend pacing, cost per result, qualified CPL and ROAS where supported. Rank exceptions by money at risk. | Every figure must reconcile to a stored snapshot. Show platform, currency, event, attribution window and data age. Withhold unsupported conclusions. |
| Suggestions | Each card shows observation, evidence, hypothesis, proposed test, caveat, owner, metric and next review date. | Approve, dismiss or revise with a reason. Track outcomes and avoid invented impact percentages. |
| Market research | Brief from approved public sources, agency-supplied URLs or a paid search tool. Link each factual finding to its source and date. | Distinguish observed offers from inferred positioning. Never infer a competitor's spend, conversion rate or ROAS from ad presence. Respect provider retention and display terms. |
| Keyword research | Import a redacted search-term export first. Cluster by intent, location and language, surface costly irrelevant terms and tee up candidate negatives. Add live planning when approved. | Distinguish actual search terms, planner estimates and AI ideas. Missing volume and CPC remain unavailable. Check conversion lag and false exclusions before approval. |
| Ad copy | Carry the client's offer, tone, landing page, approved claims and keyword group into channel-specific variants. Start with English and test Hindi or Hinglish where agencies request it. | Enforce channel limits, check factual claims, require review by someone fluent in the target language, then export. Track each tested version. |
| External AI access | Read a verified snapshot, ask why a metric moved, then save a draft in the same client workspace. | The UI and the AI tool see the same data, enforce the same permissions and share one budget. |

The [current insight service](../lib/services/insight.ts#L82) sends four lifetime totals to a [short prompt](../lib/services/ai/prompts.ts). It lacks the time series, targets, search terms, qualification data and evidence references needed for this pitch. Calculate the business metrics with tested code. Give the language model validated inputs and ask it to explain, prioritize and draft. For the first pilot, score a fixed set of anonymized examples for numerical accuracy, unsupported claims, useful suggestions and reviewer acceptance before selecting a model.

**Pricing experiment.** Keep ₹1,499/month as a limited reporting and import offer. Test ₹2,999/month for ten clients with 40 assessments, 100 drafting or clustering tasks, 20 research briefs and capped MCP usage. Test willingness to renew before making this permanent. Meter extra research separately. Ask three pilot agencies to complete four weekly reviews and record minutes saved, suggestions approved and actually tested, incorrect suggestions, support time and renewal at the full price. The ₹1,999 blended price in the calculator keeps the comparison with the [earlier review](india-launch-review-2026-12-15.md) consistent.

## MCP design

1. **Expose SuperAdverts as an MCP server first.** Use [Streamable HTTP](https://modelcontextprotocol.io/docs/learn/architecture) with [MCP authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization). Register a small set of typed tools such as `list_clients`, `get_sync_status`, `compare_campaigns` and `get_assessment`. Add `draft_ad_copy` and `save_experiment_draft` behind separate permissions after the read path works. Run the first integration test with one compatible remote client. Validate each additional host before promising support.
2. **Use approved external MCP servers from inside SuperAdverts.** First try a customer-approved CRM or Sheets connector returning only qualified lead counts for selected client, source and period. Fall back to a redacted CSV. Add an approved research source next. Evaluate [Google's existing Ads MCP server](https://developers.google.com/google-ads/api/docs/developer-toolkit/mcp-server) in read-only mode for interactive investigations. Retain a scheduled direct API sync for predictable snapshots and deduplication. A connector is subject to the underlying service's access limits.
3. **Share one authorization and cost boundary.** Authenticate the user, validate the audience, bind every operation to agency, selected clients and permission scopes, and recheck access when a queued job starts. Never pass an incoming MCP bearer token to downstream providers. Encrypt separate downstream grants, support revocation and keep keys and personal lead data out of model context and logs. Apply approved-tool lists, payload limits, timeouts, a maximum number of tool calls and a per-run spend cap. Treat external text as untrusted evidence. Require explicit human approval before any external action. Leave campaign publishing, budget changes and autonomous spending disabled for the pilot.
4. **Separate bills.** A read from a customer's assistant can serve cached data without calling your model. If SuperAdverts starts a paid workflow, reserve credits, return a job ID, deduplicate repeated requests and record actual tokens, tool calls and search charges. Customer AI subscriptions, premium connector licenses and any separate MCP hosting are outside the model.

**Google approval affects the roadmap.** [Explorer access](https://developers.google.com/google-ads/api/docs/api-policy/access-levels) allows 2,880 production operations/day but excludes planning. Apply for Basic or Standard and check permitted use for the intended campaign-planning workflow. Basic allows 15,000 operations/day. [Keyword ideas, historical metrics and forecasts](https://developers.google.com/google-ads/api/docs/best-practices/quotas) have a 1 request/second/customer limit. Batch inputs, deduplicate and [cache eligible results](https://developers.google.com/google-ads/api/docs/keyword-planning/overview). Use imported files until data access and reuse are confirmed.

## Platform access constraints and onboarding fallback

Two real-world platform hurdles affect **live testing and self-service OAuth onboarding**, though neither stops core product development:

1. **Founder Meta Ad Manager ban (hacked page in 2016).**
   - **What it affects:** Live Meta Marketing API testing from your own profile, and Meta App Review if the app is owned solely by that restricted profile. To let external agencies connect their ad accounts via `ads_read`, Meta requires [Business Verification](https://www.facebook.com/business/help/2058515294227817) (linking the Meta App to a verified Business Portfolio via an eligible Business Admin) and [App Review for Advanced Access](https://developers.facebook.com/docs/resp-tech/guides-and-references/app-review-guide). A restricted personal account typically cannot run test ad accounts in Development Mode or pass Business Admin verification smoothly.
   - **What it does *not* affect:** Engineering work on Meta metric parsing, conversion mapping, AI campaign assessment, research, ad copywriting, and MCP tooling—all of which can be built and verified against recorded Meta API fixtures and authorized agency CSV exports.
   - **Mitigation:**
     - **Do not create a duplicate personal Facebook profile** to bypass a ban; Meta treats ban evasion as an account-integrity violation that can disable the app later.
     - **Separate business ownership from the banned personal profile:** Have a registered business entity's Meta Business Portfolio administered by an unbanned co-founder, director, or authorized Business Admin in good standing own the production Meta App and complete Business Verification using official registration documents (e.g., incorporation, PAN, GST).
     - **Ship Meta via CSV / Google Sheets ingestion on Day 1:** Let agencies upload Meta Ads Manager campaign exports (or sync from an agency-owned Google Sheet) into the same `CampaignMetric` pipeline. Agencies get full Meta reporting, AI assessment, and copywriting immediately even while Meta App Review is pending or deferred.

2. **Google Ads connection and setup friction.**
   - **Operator setup vs. customer setup:** The tedious Google Cloud Console configuration (creating the Cloud project, enabling the Ads API, configuring OAuth consent, completing [sensitive-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) for `https://www.googleapis.com/auth/adwords`, and requesting Cloud-project Ads API access levels—which replaced legacy developer tokens on September 9, 2026) is a **one-time operator job**. Agency customers should **never** touch Google Cloud Console or developer credentials; they only click **Connect Google Ads** and approve OAuth.
   - **Why the current codebase makes it harder than necessary:** [The current setup guide](setup-guide.md) still documents the retired developer-token flow, [google-ads.ts](../lib/integrations/google-ads.ts#L87) throws if `GOOGLE_ADS_DEVELOPER_TOKEN` is missing, and the current 1:1 client schema forces agencies to repeat Google OAuth for every client without an MCC (`login-customer-id`) account picker.
   - **Mitigation:**
     - **Remove the per-client friction:** Implement `ProviderAuthorization` + `AdAccountLink` with an MCC child-account picker (P0.3.3) so an agency connects Google **once** and attaches 10–50 clients in one screen, and remove the mandatory developer-token check (P0.3.4).
     - **De-risk pilot and early onboarding with zero-API ingestion:** Build an authorized **CSV / Google Sheets importer** (and optionally an agency-pasted read-only Google Ads Script that exports daily campaign and search-term rows to a Google Sheet). This lets pilots start in 5 minutes with zero Google OAuth or Basic-access review delays, and keeps working if an agency client is slow to grant MCC permissions.
     - **Sequence the Google approvals realistically:** Start development with Google Ads **Test Account** access + CSV/Sheets imports, request **Explorer** access (2,880 ops/day) for initial live reporting validation and OAuth verification, and apply for **Basic** access (15,000 ops/day) only when ready to enable live Keyword Planner lookups.

| Path | Setup effort | Unlocks | When to use |
| --- | --- | --- | --- |
| Authorized CSV / Google Sheets import | Very low (minutes, no app review) | Google & Meta metrics, search terms, AI assessment, reports, copywriting | Immediate development, 3-agency paid pilot, Meta fallback while banned/unverified |
| Google Ads OAuth (one-time operator Cloud setup + agency MCC picker) | Medium-High once for operator; 1 click for agency | Automated daily Google sync, search terms, Keyword Planner (with Basic access) | Pilot graduation once OAuth verification and Explorer/Basic access pass |
| Meta OAuth (`ads_read` Advanced Access via verified entity Business Portfolio) | High (requires unbanned Business Admin + Business Verification + App Review) | Automated daily Meta sync without manual exports | After entity Business Verification is confirmed in good standing; otherwise keep CSV/Sheets fallback |

## Monthly cost model

These are scenario estimates for the **proposed** AI-enabled service. There was no connected production billing or usage telemetry in the review. Rates are in USD before taxes unless stated. ₹95/USD is a rounded planning assumption with currency headroom. Plans, regional availability, credit rules and payment terms can change.

| Agencies | Clients | Technology incl. reserve | With gateway and support | Monthly subscriptions at ₹1,999 | Contribution before other expenses |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 30 | ₹4,354 | ₹5,224 | ₹5,997 | ₹773 |
| 10 | 100 | ₹5,427 | ₹8,327 | ₹19,990 | ₹11,663 |
| 50 | 500 | ₹11,559 | ₹26,058 | ₹99,950 | ₹73,892 |
| 100 | 1,000 | ₹21,409 | ₹50,407 | ₹1,99,900 | ₹1,49,493 |
| 500 | 5,000 | ₹83,819 | ₹2,28,809 | ₹9,99,500 | ₹7,70,691 |

**At ten agencies**, monthly hosting, database, queue and email total approximately ₹2,483. Allow ₹1,615 for operations, ₹531 for AI tokens and ₹798 for search. Add ₹400 for payment processing and ₹2,500 for recurring support. Three agencies on the ₹1,499 tier alone would incur a shortfall of about ₹697/month at this same workload. Validate reduced usage before discounting.

**What can erode the margin.** At ten agencies, increasing support to two hours per agency raises total modeled cost to ₹15,827. Running 100 research briefs per agency instead of 20 raises it to ₹13,287 at the original support level. Using Hydrogen for every task costs about ₹9,577 total with default usage. These are independent changes. Do not offer unlimited searches, agent loops or support.

### Assumptions and price references

- **Website and workers.** One [Vercel Pro](https://vercel.com/pricing) seat costs $20/month with $20 of usage credit. Use [Mumbai function rates](https://vercel.com/docs/functions/usage-and-pricing) of $0.140/active CPU hour, $0.0116/provisioned GB-hour and $0.60/million invocations. Assume 5,000 interactive requests and 400 MCP reads per agency monthly, 50 ms active CPU and 300 ms elapsed each. Budget 200 ms CPU and 5 seconds elapsed per job attempt, 2 GB per invocation, without shared-memory savings. Apply the credit once. Other metered traffic and services can consume it. Benchmark the real worker before committing.
- **Database.** [Turso monthly pricing](https://turso.tech/pricing?frequency=monthly) lists Developer at $5.99 with 9 GB, 2.5 billion rows read and 25 million written. Scaler costs $29 with 24 GB, 100 billion rows read and 100 million written. The model selects Scaler at 100 agencies or above 20 million budgeted writes, whichever comes first. Allow three writes per logical campaign upsert as a planning proxy for overhead. Actual billed reads and writes require dashboard measurement. Include $0.80/million writes above Scaler's allowance. Read and storage overages are excluded. Large unindexed scans could invalidate these estimates.
- **Queue and notification.** [QStash](https://upstash.com/pricing/qstash) costs $1/100,000 attempts. Budget 10% retries on provider syncs plus per-agency monthly jobs for 40 reviews, 100 drafts/clusters, 20 briefs, 40 reports, 50 messages and 20 maintenance tasks. [SES](https://aws.amazon.com/ses/pricing/) outbound email costs $0.10/1,000 before attachments and add-ons. Send links. Paid WhatsApp delivery is excluded.
- **AI.** Sample routing uses [GPT-6 Luna](https://developers.openai.com/api/docs/pricing) at $0.10 input and $0.50 output per million tokens for 40 assessments × 6,000/1,000 tokens and 100 draft or cluster jobs × 2,000/600. Use [Gemini 4 Hydrogen](https://ai.google.dev/gemini-api/docs/pricing) at $1.50/$7.50 per million for 20 research briefs × 8,000/1,500, including billed reasoning in the output budget. These are pricing examples. The existing adapters, model support, latency, token use and quality still require validation. Neither model was invoked on customer data.
- **Web research.** Budget three individual Google Search grounding queries per brief at $14/1,000, or about ₹6.20 per brief including Hydrogen tokens. Google's [pricing](https://ai.google.dev/gemini-api/docs/pricing) lists 5,000 shared free queries/month for eligible models and a daily cap. The default ignores the free pool for a conservative estimate. Check project limits and peaks before onboarding. At 500 agencies, 30,000 monthly searches average 1,000/day and a weekly burst could exceed 1,500/day.
- **Reserve and people.** Allow $15 + $0.20/agency monthly for domain, monitoring, backup storage, logging and unexpected usage. This is a contingency, not a quoted bundle. Assume 30 minutes of support per agency at ₹500/hour. [Razorpay](https://razorpay.com/pricing/) advertises a 2% domestic platform fee plus GST. Only the 2% base fee is modeled. Confirm the actual recurring-payment agreement.
- **Excluded.** GST and other taxes, currency fees, extra seats, engineering and founder pay outside support, acquisition, onboarding, refunds, legal review, premium keyword/SEO datasets, paid connector or AI host licenses, paid messaging, image/video generation and unusually high network or database usage. The contribution column is not net profit.

## Workload and operating requirements

Assume ten clients per agency, one account on each of two platforms per client, ten active campaigns per platform and a seven-day overlap refreshed once daily in a 30-day month. An upsert is an insert or update, so the same historical row can be touched many times.

| Agencies | Provider jobs/day | Logical metric upserts/month | Distinct rows in 90 days | Emails/month | Concurrent workers for a two-hour window* |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 60 | 126,000 | 54,000 | 150 | 1 |
| 10 | 200 | 420,000 | 180,000 | 500 | 1 |
| 50 | 1,000 | 2,100,000 | 900,000 | 2,500 | 2 |
| 100 | 2,000 | 4,200,000 | 1,800,000 | 5,000 | 3 |
| 500 | 10,000 | 21,000,000 | 9,000,000 | 25,000 | 14 |

*Estimated simultaneous sync slots = round up (provider jobs × 5 seconds × 2 headroom / 7,200 seconds). A slot is one active job, not a dedicated server. Recalculate with measured hosted duration and provider throttling. At 100 agencies, 30 seconds per job would require 17 slots by this rule. A first 90-day import at that scale adds 1.8 million metric rows. Keep backfills separate from daily jobs.*

### Local performance check

Ran the actual Prisma analytics and report services on Node 24 against disposable native SQLite, both migrations applied. Generated 90 complete days of synthetic campaign records at the densities above. One analytics operation ran agency summary, top campaigns and spend trend concurrently, checking the totals. After warm-up, each sequential test used 20 samples and the burst used six groups of five operations. The report benchmark includes saving HTML locally. No HTTP, remote database, live provider, AI or email latency is included.

| Dataset and query-planner state | Analytics p95 | Five-at-once analytics p95 | Single report p95 |
| --- | ---: | ---: | ---: |
| 100 clients, current schema, fresh load | 44 ms | 117 ms | 28 ms |
| 1,000 clients, current schema, fresh load | 255 ms | 1,300 ms | 25 ms |
| 1,000 clients, current schema after SQLite ANALYZE | 26 ms | 69 ms | 28 ms |
| 1,000 clients, two additional indexes without stored planner statistics | 16 ms | 71 ms | 22 ms |
| 1,000 clients, both indexes and ANALYZE, repeat | 21 ms | 64 ms | 28 ms |

The local file reached about 400 MB at 1.8 million metrics and 472 MB after adding indexes on `Client(agencyId)` and `CampaignMetric(clientId, date)`. Results are directional. Warm caches, query statistics, row shape and small sample sizes matter. Confirm hosted query plans, rows read and write amplification before adding indexes or maintenance jobs. This was a service benchmark, **not a validated capacity claim for the website**. All experimental changes were confined to the disposable database.

### Operating plan

1. **Pilot.** Keep Next.js and the existing Prisma/libSQL path. Place functions close to the database and measure round trips from India. Start with a 2 GB worker configuration and two concurrent sync slots for the pilot, separately limiting research. No GPU or always-on model server is assumed. Use a durable queue, short worker handlers and a job table visible to operators. The [existing cron handler](../app/api/cron/generate-reports/route.ts) loops across all clients and accepts POST. [Vercel Cron sends GET](https://vercel.com/docs/cron-jobs). Use a signed scheduled POST through the queue or an authenticated GET dispatcher that only enqueues due work.
2. **Daily sequence.** Stagger refresh by ad account timezone. Refresh expiring credentials, fetch each platform independently, validate and write in bounded batches, then compute daily aggregates. Show last successful sync and partial failures. Only generate a review when both required sources are ready. Run AI drafts and approved report deliveries separately. Mark delivery by client, recipient, period and revision so retries remain safe.
3. **Keep work bounded.** The [sync implementation](../lib/services/sync.ts) awaits each metric upsert. At 100 agencies this implies 140,000 sequentially issued row operations per day across all syncs. Test batching, skipping unchanged rows and summarizing trends in SQL. Limit parallelism per provider, tenant and account. Retry transient errors with backoff, quarantine exhausted jobs, alert on backlog and make reruns idempotent. Never replay a seven-day window every hour by default.
4. **Quota planning.** At 100 agencies, one daily Google campaign query per client takes roughly 1,000 operations/day. A separate daily search-term query adds another 1,000. Twenty planning runs per agency per month at two requests each add about 133/day. At 500 agencies the same pattern reaches about 10,667/day before retries, discovery and onboarding. Reserve headroom and use provider counters. The calculator's alert assumes campaign sync plus these planning requests, without a separate daily search-term pull. Measure Meta response usage and provider-specific throttling independently.
5. **Staging acceptance targets.** Rehearse 100, 1,000 and eventually 5,000 synthetic clients on hosted libSQL. Run 5, 20 and 50 simultaneous sessions, mix dashboard reads with sync and draft traffic for 30 minutes and test a two-hour scheduled burst. Proposed targets are p95 interactive reads below 750 ms, enqueue requests below 500 ms, fewer than 1% unexpected errors and 99% of eligible daily syncs finished in the target window. Force provider timeouts, revoked credentials, retries and duplicate deliveries. Require no cross-agency responses, duplicate sends or fabricated data.
6. **Operating routine.** Review failed syncs, oldest job, missing data, throttling, AI spend and email failures daily. At 70% and 90% of each configured budget, notify the operator. Block additional paid tool calls at the hard cap and preserve access to existing results. Each week reconcile native ad figures, actual provider bills and support minutes per agency. Each month test restoring backups and revoking a connector. Re-evaluate workers or a managed PostgreSQL migration only if representative tests show a sustained bottleneck or recovery requirements demand it.
