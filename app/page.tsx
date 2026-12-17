import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  Bot,
  Check,
  Globe,
  Shield,
  Target,
  Users,
  Zap,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const highlights = [
  { value: "Google + Meta", label: "Unified Multi-Client Workspace" },
  { value: "CSV & API", label: "Flexible Onboarding Paths" },
  { value: "INR / IST", label: "Built for Indian Agencies" },
  { value: "Human-in-Loop", label: "Approval Before Action" },
];

const features = [
  {
    icon: Globe,
    title: "Google Ads & Meta Ads in One Place",
    description:
      "Bring multi-client Google and Meta campaign metrics into one agency workspace via OAuth or authorized CSV/Google Sheets exports.",
  },
  {
    icon: Target,
    title: "Accurate Conversions, CPA & ROAS",
    description:
      "Track configured lead or purchase conversions separately by platform without inflated engagement counts or fabricated ROAS.",
  },
  {
    icon: BarChart3,
    title: "Weekly & Monthly Client Reports",
    description:
      "Generate clean period-over-period client reports with transparent date windows and sync freshness indicators.",
  },
  {
    icon: Bot,
    title: "Evidence-Grounded AI Workflows",
    description:
      "Use configured OpenAI, Anthropic, or Gemini models to surface campaign insights, review priorities, and draft next experiments.",
  },
  {
    icon: Users,
    title: "Agency Roles & Team Access",
    description:
      "Separate agency admins and read-only team members with strict tenant isolation across every client workspace.",
  },
  {
    icon: Shield,
    title: "Security-First Architecture",
    description:
      "Encrypted OAuth credentials at rest, single-use session-bound OAuth state, HTML-escaped reports, and strict agency scoping.",
  },
];

const pilotPlans = [
  {
    name: "Starter Pilot",
    price: "1,499",
    period: "month",
    description: "For small performance agencies streamlining recurring client reporting.",
    features: [
      "Up to 10 client workspaces",
      "Google Ads & Meta Ads (CSV/Sheets + API)",
      "Weekly & monthly client reports",
      "INR formatting & IST period windows",
    ],
    cta: "Request Pilot Access",
    popular: false,
  },
  {
    name: "Professional Pilot",
    price: "2,999",
    period: "month",
    description: "For agencies combining recurring reports with AI campaign reviews.",
    features: [
      "Up to 10 client workspaces",
      "Google Ads & Meta Ads ingestion",
      "Metered AI campaign assessments & drafts",
      "Role-based team access",
      "Guided pilot onboarding",
    ],
    cta: "Request Pilot Access",
    popular: true,
  },
  {
    name: "Agency",
    price: "6,999",
    period: "month",
    description: "For larger teams needing higher client allowances and custom workflows.",
    features: [
      "20+ client workspaces",
      "Higher monthly AI workflow budgets",
      "Priority onboarding & support",
      "Custom integrations roadmap",
    ],
    cta: "Contact Sales",
    popular: false,
  },
];

export default function LandingPage() {
  return (
    <div className="flex min-h-screen flex-col">
      {/* Navigation */}
      <header className="sticky top-0 z-50 border-b bg-background/80 backdrop-blur-sm">
        <nav className="container mx-auto flex h-16 items-center justify-between px-4">
          <Link href="/" className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary">
              <Zap className="h-5 w-5 text-primary-foreground" />
            </div>
            <span className="text-xl font-bold">SuperAdverts</span>
          </Link>
          <div className="hidden items-center gap-8 md:flex">
            <Link href="#features" className="text-sm text-muted-foreground hover:text-foreground">
              Features
            </Link>
            <Link href="#pricing" className="text-sm text-muted-foreground hover:text-foreground">
              Pilot Pricing
            </Link>
            <Link href="/contact" className="text-sm text-muted-foreground hover:text-foreground">
              Contact
            </Link>
            <Link href="/login" className="text-sm text-muted-foreground hover:text-foreground">
              Sign In
            </Link>
            <Button asChild>
              <Link href="/signup">Start Free Pilot</Link>
            </Button>
          </div>
          <Button asChild className="md:hidden">
            <Link href="/signup">Start Free Pilot</Link>
          </Button>
        </nav>
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative overflow-hidden py-20 md:py-28">
          <div className="container mx-auto px-4 text-center">
            <div className="mb-6 inline-flex items-center rounded-full border bg-muted/60 px-4 py-1.5 text-xs font-medium text-muted-foreground">
              Early Pilot · Built for Indian Performance Marketing Agencies
            </div>
            <h1 className="mx-auto max-w-4xl text-4xl font-bold tracking-tight md:text-6xl">
              Spot which client campaigns need attention—and decide what to test next
            </h1>
            <p className="mx-auto mt-6 max-w-2xl text-lg text-muted-foreground">
              SuperAdverts helps performance agencies unify Google Ads and Meta Ads metrics, verify
              real CPA and ROAS without spreadsheet chaos, and prepare client-ready reviews faster.
            </p>
            <div className="mt-10 flex flex-col items-center justify-center gap-4 sm:flex-row">
              <Button size="lg" asChild className="h-12 px-8">
                <Link href="/signup">
                  Start Free Pilot
                  <ArrowRight className="ml-2 h-5 w-5" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild className="h-12 px-8">
                <Link href="/login">Agency Sign In</Link>
              </Button>
            </div>

            {/* Highlights Strip */}
            <div className="mx-auto mt-16 grid max-w-4xl grid-cols-2 gap-6 border-t pt-10 md:grid-cols-4">
              {highlights.map((item) => (
                <div key={item.label}>
                  <div className="text-2xl font-bold text-primary">{item.value}</div>
                  <div className="mt-1 text-sm text-muted-foreground">{item.label}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Features Section */}
        <section id="features" className="border-t bg-muted/30 py-20">
          <div className="container mx-auto px-4">
            <div className="mx-auto max-w-2xl text-center">
              <h2 className="text-3xl font-bold md:text-4xl">
                Built around verifiable agency workflows
              </h2>
              <p className="mt-4 text-muted-foreground">
                Every metric reconciles to stored campaign snapshots, with clear channel attribution
                and human review before anything reaches a client.
              </p>
            </div>
            <div className="mt-14 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {features.map((feature) => (
                <Card key={feature.title} className="border-border/60">
                  <CardHeader>
                    <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                      <feature.icon className="h-5 w-5 text-primary" />
                    </div>
                    <CardTitle className="text-lg">{feature.title}</CardTitle>
                    <CardDescription>{feature.description}</CardDescription>
                  </CardHeader>
                </Card>
              ))}
            </div>
          </div>
        </section>

        {/* Pricing Section */}
        <section id="pricing" className="border-t py-20">
          <div className="container mx-auto px-4">
            <div className="mx-auto max-w-2xl text-center">
              <h2 className="text-3xl font-bold md:text-4xl">Pilot Pricing (INR)</h2>
              <p className="mt-4 text-muted-foreground">
                Currently onboarding founder-supported agency pilots. Plans exclude applicable GST.
              </p>
            </div>
            <div className="mx-auto mt-14 grid max-w-5xl gap-8 md:grid-cols-3">
              {pilotPlans.map((plan) => (
                <Card
                  key={plan.name}
                  className={
                    plan.popular ? "border-primary shadow-md" : "border-border/60"
                  }
                >
                  <CardHeader>
                    <CardTitle>{plan.name}</CardTitle>
                    <CardDescription>{plan.description}</CardDescription>
                    <div className="mt-4">
                      <span className="text-3xl font-bold">₹{plan.price}</span>
                      <span className="text-sm text-muted-foreground"> / {plan.period}</span>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <ul className="space-y-2.5 text-sm">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2">
                          <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                    <Button
                      asChild
                      className="w-full"
                      variant={plan.popular ? "default" : "outline"}
                    >
                      <Link href="/contact">{plan.cta}</Link>
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>

            <div className="mt-12 text-center">
              <p className="text-muted-foreground">
                Have questions or want a sample review on a redacted export?{" "}
                <Link href="/contact" className="text-primary underline">
                  Contact us
                </Link>
              </p>
            </div>
          </div>
        </section>

        {/* CTA Section */}
        <section className="bg-primary py-20 text-primary-foreground">
          <div className="container mx-auto px-4 text-center">
            <h2 className="text-3xl font-bold md:text-4xl">
              Try SuperAdverts on one client account first
            </h2>
            <p className="mx-auto mt-4 max-w-2xl text-lg text-primary-foreground/80">
              Start with an authorized CSV or Google Sheets export—verify every number against your
              ad manager before connecting live accounts.
            </p>
            <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
              <Button size="lg" variant="secondary" asChild className="h-12 px-8">
                <Link href="/signup">
                  Create Free Pilot Account
                  <ArrowRight className="ml-2 h-5 w-5" />
                </Link>
              </Button>
              <Button
                size="lg"
                variant="outline"
                asChild
                className="h-12 border-primary-foreground/20 px-8 text-primary-foreground hover:bg-primary-foreground/10"
              >
                <Link href="/pricing">View Plan Details</Link>
              </Button>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t py-12">
        <div className="container mx-auto px-4">
          <div className="grid gap-8 md:grid-cols-3">
            <div>
              <Link href="/" className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary">
                  <Zap className="h-5 w-5 text-primary-foreground" />
                </div>
                <span className="text-xl font-bold">SuperAdverts</span>
              </Link>
              <p className="mt-4 text-sm text-muted-foreground">
                Performance marketing intelligence and reporting workspace for Indian agencies.
              </p>
            </div>
            <div>
              <h4 className="font-semibold">Product</h4>
              <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
                <li>
                  <Link href="#features" className="hover:text-foreground">
                    Features
                  </Link>
                </li>
                <li>
                  <Link href="/pricing" className="hover:text-foreground">
                    Pricing
                  </Link>
                </li>
                <li>
                  <Link href="/contact" className="hover:text-foreground">
                    Request Pilot
                  </Link>
                </li>
                <li>
                  <Link href="/login" className="hover:text-foreground">
                    Sign In
                  </Link>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold">Legal</h4>
              <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
                <li>
                  <Link href="/privacy" className="hover:text-foreground">
                    Privacy Policy
                  </Link>
                </li>
                <li>
                  <Link href="/terms" className="hover:text-foreground">
                    Terms of Service
                  </Link>
                </li>
                <li>
                  <Link href="/security" className="hover:text-foreground">
                    Security
                  </Link>
                </li>
              </ul>
            </div>
          </div>
          <div className="mt-12 border-t pt-8 text-center text-sm text-muted-foreground">
            © 2026 SuperAdverts. All rights reserved.
          </div>
        </div>
      </footer>
    </div>
  );
}
