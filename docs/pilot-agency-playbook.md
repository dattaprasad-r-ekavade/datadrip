# SuperAdverts 3-Agency Paid Pilot Playbook (`P4.6.1`)

Operational checklist for validating SuperAdverts with **three paying Indian performance marketing agencies** across **four weekly review cycles**, grounded in [docs/ai-product-and-operations.md](ai-product-and-operations.md#first-product-to-sell).

---

## 1. Ideal Pilot Agency Profile

- **Segment:** Boutique Indian performance agencies managing **5–15 lead-generation accounts** (education, healthcare/clinics, real estate, B2B services, local D2C).
- **Pain point:** Account managers spend 2–4 hours/client/week exporting Google + Meta numbers, cross-checking CRM qualified leads, mining negative keywords, and drafting weekly client updates.
- **Offer Structure (Pricing Experiment):**
  - **Reporting & Import Tier (`₹1,499/month`):** Limited CSV/Sheets import + scheduled client reports.
  - **AI Campaign Assistant Pilot (`₹2,999/month`):** Up to 10 clients, 40 campaign assessments, 100 ad copy/keyword clustering jobs, 20 grounded research briefs, and capped MCP read/draft usage.
  - **Pilot Terms:** Bill via manual Razorpay/UPI invoice (`PILOT_MANUAL`) for Month 1; evaluate full-price renewal at Week 4.

---

## 2. Day-1 Onboarding Workflow (No OAuth Blockers Required)

Before live Google OAuth sensitive-scope verification or Meta Business Verification is finalized, onboard agencies in under 15 minutes using authorized redacted exports:

1. **Workspace Setup (5 min):**
   - Create agency account on `https://www.superadverts.in/`, set timezone (`Asia/Kolkata`), brand logo/color, and initial `QuotaOverride` limits.
   - Add 3–10 active client workspaces.
2. **Data Ingestion (5 min):**
   - Upload 14+ complete days of redacted **Google Ads** and/or **Meta Ads Manager** daily campaign CSVs via the client **CSV / Sheets Import** flow (or connect the read-only Google Ads Script into an agency-owned Google Sheet).
   - Optionally upload a redacted **Search Terms CSV** into `/dashboard/keywords` and a **CRM Qualified Leads CSV** (or read-only MCP CRM connector via `/dashboard/mcp`).
3. **Baseline 7-Day Reconciliation (`P1.1.4` gate):**
   - Run `scripts/reconcile-7day-exports.ts` against the agency's native 7-day export for the first client and archive the Markdown output before presenting any AI recommendation:
     ```bash
     npx tsx scripts/reconcile-7day-exports.ts \
       --platform GOOGLE \
       --native path/to/native-7d.csv \
       --client-id <clientId> \
       --timezone Asia/Kolkata \
       --currency INR \
       --out-md reconciliation-client1-google.md
     ```

---

## 3. Four-Week Review Cadence

Run one structured 30-minute review per agency each week and log every row in [docs/pilot-agency-tracker.csv](pilot-agency-tracker.csv):

| Week | Focus | Core SuperAdverts Workflows Used | Metrics to Log |
| --- | --- | --- | --- |
| **Week 1** | Baseline & Trust | CSV/Sheets import, 7-day reconciliation (`P1.1.4`), first Campaign Assessment (period-over-period comparison), first Client Report | Reconciliation pass/fail, factual accuracy %, setup/support minutes |
| **Week 2** | Actionable Tests | Search-term upload → Negative Keyword shortlist (`/dashboard/keywords`), 2–3 structured Experiment Hypotheses with owner & review date, Ad Copy variants (`/dashboard/copywriting`) | Suggestions generated vs approved vs actually applied in ad accounts, time saved |
| **Week 3** | Outcome Loop | Revisit Week 2 approved experiments after conversion-lag window, check CRM qualified CPL discrepancies (`/dashboard/mcp` or CSV), generate Market Research brief | Outcome accuracy, incorrect/unhelpful suggestions caught, AI token/search cost (INR) |
| **Week 4** | Renewal Decision | Full monthly report delivery, MCP assistant demo (read-only snapshot + draft), commercial renewal conversation | Total hours saved, support burden, actual full-price renewal (`YES` / `NO`) |

---

## 4. Numerical & Suggestion Accuracy Rubric

Before trusting any AI output with a client, score each weekly review on four binary/numeric checks:
1. **Numerical accuracy:** Every spend, CPL, CPA, and ROAS figure cited matches the stored `CampaignMetric` snapshot (100% required; zero invented numbers).
2. **Evidence grounding:** Every suggestion states observation, evidence window, attribution/conversion-lag caveat, hypothesis, and next review date.
3. **No unsupported claims:** Zero fabricated competitor spend/ROAS, zero invented keyword volume on AI ideas (`Volume Unavailable` preserved), zero unverified ad claims.
4. **Reviewer acceptance rate:** `% of generated suggestions approved or revised for live testing` (target `>= 50%` by Week 3).

---

## 5. Exit & Go / No-Go Criteria (`P4.6.1` Completion Gate)

Mark `P4.6.1` complete in [TASKLIST.md](../TASKLIST.md#L436-L439) only after all three agencies finish 4 review cycles and the following table is filled with real measured numbers:

- [ ] **3 paying agencies** completed all 4 weekly review cycles.
- [ ] **Reconciliation (`P1.1.4`):** 100% match verified on spend, impressions, clicks, and configured conversions over 7+ complete consecutive days.
- [ ] **Unit Economics:** Actual AI + search COGS and support minutes per agency stay within the [monthly cost model](ai-product-and-operations.md#monthly-cost-model) (`<= 30 min/agency/month` recurring support target).
- [ ] **Renewal Target:** At least **2 of 3 agencies renew at full price** (`₹2,999/month` AI tier or `₹1,499/month` reporting tier).
