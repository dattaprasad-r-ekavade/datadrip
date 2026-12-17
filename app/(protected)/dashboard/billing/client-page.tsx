"use client";

import Link from "next/link";
import { Check, CreditCard, ShieldCheck, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export interface BillingPageProps {
  isSuperAdmin: boolean;
  selfServiceEnabled: boolean;
  agency: {
    id: string;
    name: string;
    plan: string;
    billingStatus: string;
    clientCount: number;
    userCount: number;
    monthlyCreditsUsed: number;
  } | null;
  activePlanLimits: {
    name: string;
    priceMonthly: number;
    clientLimit: number | null;
    userLimit: number | null;
    aiCredits: number | null;
  } | null;
  plans: Array<{
    id: string;
    tier: string;
    name: string;
    description: string | null;
    priceMonthly: number;
    features: string[];
  }>;
  invoices: Array<{
    id: string;
    invoiceNumber: string;
    planTier: string;
    amountInr: number;
    gstAmountInr: number;
    totalInr: number;
    status: string;
    issuedAt: string;
  }>;
}

const formatInr = (amount: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(amount);

export default function BillingClientPage({
  isSuperAdmin,
  selfServiceEnabled,
  agency,
  activePlanLimits,
  plans,
  invoices,
}: BillingPageProps) {
  return (
    <div className="container mx-auto py-8 space-y-8">
      {isSuperAdmin && (
        <Card className="border-blue-300 bg-blue-50/70">
          <CardHeader>
            <CardTitle>Platform Admin View</CardTitle>
            <CardDescription>
              Super admins manage plan definitions and agency subscriptions from the Admin panel.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link href="/admin/pricing">Manage Pricing Plans</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      <div>
        <h1 className="text-3xl font-bold">Billing &amp; Subscription</h1>
        <p className="text-muted-foreground">
          Real-time plan status, usage limits, and GST invoice history for your workspace.
        </p>
      </div>

      {agency && (
        <Card className="border-primary/40">
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Zap className="h-5 w-5 text-primary" />
                {activePlanLimits?.name ?? agency.plan} Plan
              </CardTitle>
              <CardDescription>
                Agency: {agency.name} · Status:{" "}
                <strong className="text-foreground">{agency.billingStatus.replace(/_/g, " ")}</strong>
              </CardDescription>
            </div>
            <div className="text-right">
              <div className="text-2xl font-bold">
                {agency.billingStatus === "FREE_PILOT"
                  ? "Free"
                  : activePlanLimits
                    ? formatInr(activePlanLimits.priceMonthly)
                    : "Custom"}
              </div>
              <div className="text-xs text-muted-foreground">
                {agency.billingStatus === "FREE_PILOT"
                  ? "No payment required during pilot"
                  : "per month + GST"}
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Active Clients</div>
                <div className="mt-1 text-xl font-bold">
                  {agency.clientCount}
                  {activePlanLimits?.clientLimit !== null && activePlanLimits?.clientLimit !== undefined
                    ? ` / ${activePlanLimits.clientLimit}`
                    : ""}
                </div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Team Members</div>
                <div className="mt-1 text-xl font-bold">
                  {agency.userCount}
                  {activePlanLimits?.userLimit !== null && activePlanLimits?.userLimit !== undefined
                    ? ` / ${activePlanLimits.userLimit}`
                    : ""}
                </div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Monthly AI Units Used</div>
                <div className="mt-1 text-xl font-bold">
                  {agency.monthlyCreditsUsed}
                  {activePlanLimits?.aiCredits !== null && activePlanLimits?.aiCredits !== undefined
                    ? ` / ${activePlanLimits.aiCredits}`
                    : ""}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {!selfServiceEnabled && (
        <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-4 text-sm text-muted-foreground">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <div>
            <p className="font-medium text-foreground">Manual Pilot Billing Active</p>
            <p className="mt-1">
              Self-service online card checkout is disabled while founder-assisted pilots are active.
              Contact us to adjust your plan tier, client allowance, or GST billing details.
            </p>
          </div>
        </div>
      )}

      {plans.length > 0 && (
        <div>
          <h2 className="mb-4 text-xl font-semibold">Available Plans</h2>
          <div className="grid gap-6 md:grid-cols-3">
            {plans.map((plan) => {
              const isCurrent = agency?.plan === plan.tier;
              return (
                <Card key={plan.id} className={isCurrent ? "border-primary" : "border-border/60"}>
                  <CardHeader>
                    <CardTitle>{plan.name}</CardTitle>
                    {plan.description && <CardDescription>{plan.description}</CardDescription>}
                    <div className="mt-3 text-2xl font-bold">
                      {formatInr(plan.priceMonthly)}
                      <span className="text-sm font-normal text-muted-foreground"> / mo</span>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <ul className="space-y-2 text-sm">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2">
                          <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                    {isCurrent ? (
                      <Button disabled variant="secondary" className="w-full">
                        Current Plan
                      </Button>
                    ) : (
                      <Button asChild variant="outline" className="w-full">
                        <Link href="/contact">Request Plan Change</Link>
                      </Button>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      <Card className="border-border/60">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CreditCard className="h-5 w-5" />
            Invoice History
          </CardTitle>
          <CardDescription>Verified invoices recorded for your agency.</CardDescription>
        </CardHeader>
        <CardContent>
          {invoices.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No invoices have been issued yet.
            </p>
          ) : (
            <div className="space-y-3">
              {invoices.map((inv) => (
                <div
                  key={inv.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-lg border p-3 text-sm"
                >
                  <div>
                    <div className="font-medium">{inv.invoiceNumber}</div>
                    <div className="text-xs text-muted-foreground">
                      {inv.planTier} · Issued {new Date(inv.issuedAt).toLocaleDateString("en-IN")}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold">{formatInr(inv.totalInr)}</div>
                    <div className="text-xs text-muted-foreground">
                      Base {formatInr(inv.amountInr)} + GST {formatInr(inv.gstAmountInr)} ·{" "}
                      {inv.status}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
