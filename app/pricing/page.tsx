import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { PricingService } from "@/lib/services/pricing";
import { Button } from "@/components/ui/button";

// Force dynamic rendering - this page queries the database
export const dynamic = "force-dynamic";

const formatCurrency = (value: number, currency: string) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(value);

const DEFAULT_PILOT_PLANS = [
  {
    id: "pilot-starter",
    name: "Starter Pilot",
    description: "For small performance agencies streamlining recurring client reporting.",
    priceMonthly: 1499,
    priceYearly: null as number | null,
    currency: "INR",
    billingInterval: "month",
    features: [
      "Up to 10 client workspaces",
      "Google Ads & Meta Ads (CSV/Sheets + API)",
      "Weekly & monthly client reports",
      "INR formatting & IST period windows",
    ],
    cta: "Request Pilot Access",
    highlighted: false,
  },
  {
    id: "pilot-professional",
    name: "Professional Pilot",
    description: "For agencies combining recurring reports with AI campaign reviews.",
    priceMonthly: 2999,
    priceYearly: null as number | null,
    currency: "INR",
    billingInterval: "month",
    features: [
      "Up to 10 client workspaces",
      "40 campaign assessments & 100 ad/keyword drafts",
      "20 grounded market research briefs",
      "Role-based team access & capped MCP usage",
      "Guided 4-week pilot onboarding",
    ],
    cta: "Request Pilot Access",
    highlighted: true,
  },
  {
    id: "pilot-agency",
    name: "Agency",
    description: "For larger teams needing higher client allowances and custom workflows.",
    priceMonthly: 6999,
    priceYearly: null as number | null,
    currency: "INR",
    billingInterval: "month",
    features: [
      "20+ client workspaces",
      "Higher monthly AI workflow budgets",
      "Priority onboarding & support",
      "Custom MCP connectors & integrations roadmap",
    ],
    cta: "Contact Sales",
    highlighted: false,
  },
];

export default async function PricingPage() {
  const dbPlans = await PricingService.listActive();

  const displayPlans =
    dbPlans.length > 0
      ? dbPlans.map((plan) => {
          const extraFeatures = [
            ...(plan.clientLimit ? [`Up to ${plan.clientLimit} client workspaces`] : []),
            ...(plan.userLimit ? [`Up to ${plan.userLimit} team members`] : []),
            ...(plan.aiCredits ? [`${plan.aiCredits} monthly AI credits`] : []),
            ...((plan.features as string[] | null | undefined) ?? []),
          ];
          return {
            id: plan.id,
            name: plan.name,
            description: plan.description ?? "",
            priceMonthly: Number(plan.priceMonthly),
            priceYearly: plan.priceYearly ? Number(plan.priceYearly) : null,
            currency: plan.currency,
            billingInterval: plan.billingInterval,
            features: extraFeatures,
            cta: "Request Pilot Access",
            highlighted: plan.tier === "GROWTH",
          };
        })
      : DEFAULT_PILOT_PLANS;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border/60">
        <div className="container mx-auto flex h-16 items-center justify-between px-4">
          <Link href="/" className="text-lg font-semibold tracking-tight">
            SuperAdverts
          </Link>
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/">Back to Home</Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href="/login">Sign In</Link>
            </Button>
            <Button size="sm" asChild>
              <Link href="/signup">Start Free Pilot</Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-16">
        <div className="mb-12 text-center">
          <h1 className="text-4xl font-bold tracking-tight">Pilot Pricing (INR)</h1>
          <p className="mt-3 text-muted-foreground">
            Free pilot access is open right now — no credit card or payment required to test.
            Future paid plans below exclude applicable GST.
          </p>
          <div className="mt-6">
            <Button size="lg" asChild>
              <Link href="/signup">Create Free Pilot Account</Link>
            </Button>
          </div>
        </div>

        <div className="mx-auto grid max-w-5xl gap-6 md:grid-cols-3">
          {displayPlans.map((plan) => (
            <div
              key={plan.id}
              className={`flex flex-col justify-between rounded-xl border p-6 ${
                plan.highlighted
                  ? "border-primary bg-card shadow-sm"
                  : "border-border/60 bg-card/50"
              }`}
            >
              <div>
                <h2 className="text-xl font-semibold">{plan.name}</h2>
                {plan.description && (
                  <p className="mt-2 text-sm text-muted-foreground">{plan.description}</p>
                )}
                <div className="mt-5 text-3xl font-bold">
                  {formatCurrency(plan.priceMonthly, plan.currency)}
                  <span className="text-sm font-normal text-muted-foreground">
                    {" "}
                    / {plan.billingInterval}
                  </span>
                </div>
                {plan.priceYearly && (
                  <div className="mt-1 text-sm text-muted-foreground">
                    {formatCurrency(plan.priceYearly, plan.currency)} billed yearly
                  </div>
                )}
                <ul className="mt-6 space-y-2.5 text-sm text-muted-foreground">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <Button
                className="mt-8 w-full"
                variant={plan.highlighted ? "default" : "outline"}
                asChild
              >
                <Link href="/contact">{plan.cta}</Link>
              </Button>
            </div>
          ))}
        </div>

        <p className="mt-10 text-center text-sm text-muted-foreground">
          Want to verify every number against a 7-day native export first?{" "}
          <Link href="/contact" className="font-medium text-foreground underline">
            Start with a redacted CSV review
          </Link>
        </p>
      </main>
    </div>
  );
}
