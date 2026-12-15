import {
  ArrowRight,
  ArrowUp,
  Bot,
  DollarSign,
  Eye,
  MousePointer,
  ShoppingCart,
  TrendingUp,
  Users,
  Zap,
} from "lucide-react";
import Link from "next/link";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AnalyticsService } from "@/lib/services/analytics";
import { SpendTrendChart } from "@/components/charts/spend-trend-chart";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { AgencyService } from "@/lib/services/agency";
import { cn } from "@/lib/utils";

const formatCurrency = (value: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(value);
const formatCompact = (value: number) =>
  new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const formatDelta = (value: number | null) =>
  value === null ? "N/A" : `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;

export default async function DashboardPage() {
  const session = await requireSession();
  const agency = await AgencyService.getUserAgency(session.user.id);

  if (!agency) {
    return (
      <Card className="border-border/60">
        <CardHeader>
          <CardTitle>No agency found</CardTitle>
          <CardDescription>Please contact an admin to assign your account.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const [summary, topCampaigns, recentInsights, insightCount, clientCount] = await Promise.all([
    AnalyticsService.getAgencySummary(agency.id, 7),
    AnalyticsService.getTopCampaigns(agency.id, 7, 5),
    prisma.insight.findMany({
      where: { client: { agencyId: agency.id } },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    prisma.insight.count({ where: { client: { agencyId: agency.id } } }),
    prisma.client.count({ where: { agencyId: agency.id } }),
  ]);

  const metrics = [
    {
      title: "Total Ad Spend",
      value: formatCurrency(summary.spend),
      change: formatDelta(summary.spendChangePct),
      trend: (summary.spendChangePct ?? 0) >= 0 ? "up" : "down",
      icon: DollarSign,
      color: (summary.spendChangePct ?? 0) >= 0 ? "text-green-500" : "text-red-500",
    },
    {
      title: "Impressions",
      value: formatCompact(summary.impressions),
      change: "Last 7 days",
      trend: "up",
      icon: Eye,
      color: "text-blue-500",
    },
    {
      title: "Clicks",
      value: formatCompact(summary.clicks),
      change: `CTR ${summary.ctr.toFixed(2)}%`,
      trend: "up",
      icon: MousePointer,
      color: "text-purple-500",
    },
    {
      title: "Conversions",
      value: formatCompact(summary.conversions),
      change: summary.cpa !== null ? `CPA ${formatCurrency(summary.cpa)}` : "CPA N/A",
      trend: "up",
      icon: ShoppingCart,
      color: "text-orange-500",
    },
  ];

  const quickStats = [
    { label: "Active Clients", value: clientCount, icon: Users },
    {
      label: "Period ROAS",
      value: summary.roas !== null ? `${summary.roas.toFixed(2)}x` : "Unavailable",
      icon: TrendingUp,
    },
    { label: "AI Insights", value: insightCount, icon: Bot },
  ];

  return (
    <div className="flex flex-col gap-6">
      {/* Welcome Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Welcome back, {session.user.name || "there"}!</h1>
          <p className="text-muted-foreground">
            Here&apos;s what&apos;s happening with your campaigns over the last 7 days.
          </p>
        </div>
        <Button asChild>
          <Link href="/dashboard/analytics">
            View Full Analytics
            <ArrowRight className="ml-2 h-4 w-4" />
          </Link>
        </Button>
      </div>

      {/* Sync Freshness Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
        <span>
          Complete period ({summary.freshness.period.timezone}):{" "}
          <strong className="text-foreground">
            {summary.freshness.period.since} to {summary.freshness.period.until}
          </strong>{" "}
          · Last synced:{" "}
          <strong className="text-foreground">
            {summary.freshness.lastSyncedAt
              ? new Date(summary.freshness.lastSyncedAt).toLocaleString("en-IN")
              : "Never"}
          </strong>
        </span>
        {(summary.freshness.failedAccountCount > 0 || summary.freshness.staleAccountCount > 0) && (
          <span className="font-medium text-amber-600">
            {summary.freshness.failedAccountCount > 0
              ? `${summary.freshness.failedAccountCount} failed sync(s)`
              : ""}
            {summary.freshness.failedAccountCount > 0 && summary.freshness.staleAccountCount > 0
              ? " · "
              : ""}
            {summary.freshness.staleAccountCount > 0
              ? `${summary.freshness.staleAccountCount} stale account(s)`
              : ""}
          </span>
        )}
      </div>

      {/* Main Metrics */}
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric) => (
          <Card key={metric.title} className="border-border/60 overflow-hidden">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {metric.title}
              </CardTitle>
              <div className={cn("rounded-full bg-muted p-2", metric.color)}>
                <metric.icon className="h-4 w-4" />
              </div>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{metric.value}</div>
              <div className="flex items-center gap-1 text-sm">
                <ArrowUp
                  className={`h-4 w-4 ${metric.trend === "up" ? "text-green-500" : "text-red-500"}`}
                />
                <span className={metric.trend === "up" ? "text-green-500" : "text-red-500"}>
                  {metric.change}
                </span>
                <span className="text-muted-foreground">
                  {metric.title === "Total Ad Spend" ? "vs previous 7 days" : ""}
                </span>
              </div>
            </CardContent>
          </Card>
        ))}
      </section>

      {/* Quick Stats Bar */}
      <Card className="border-border/60 bg-gradient-to-r from-primary/5 to-primary/10">
        <CardContent className="py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-8">
              {quickStats.map((stat) => (
                <div key={stat.label} className="flex items-center gap-3">
                  <div className="rounded-lg bg-primary/10 p-2">
                    <stat.icon className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <div className="text-xl font-bold">{stat.value}</div>
                    <div className="text-sm text-muted-foreground">{stat.label}</div>
                  </div>
                </div>
              ))}
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href="/dashboard/clients">Manage Clients</Link>
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Main Content Grid */}
      <section className="grid gap-6 lg:grid-cols-2">
        {/* AI Insights */}
        <Card className="border-border/60">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Zap className="h-5 w-5 text-primary" />
                AI Insights
              </CardTitle>
              <CardDescription>
                AI-powered recommendations grounded in synced campaign data
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" asChild>
              <Link href="/dashboard/insights">View All</Link>
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {recentInsights.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                <p>No AI insights generated yet.</p>
                <p className="mt-1">
                  Sync a client&apos;s ad metrics, then generate insights from the Insights page.
                </p>
                <Button variant="outline" size="sm" className="mt-4" asChild>
                  <Link href="/dashboard/insights">Go to Insights</Link>
                </Button>
              </div>
            ) : (
              recentInsights.slice(0, 3).map((insight) => (
                <div key={insight.id} className="flex items-center gap-4 rounded-lg border p-3">
                  <div
                    className={cn(
                      "flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold",
                      insight.impactScore >= 80
                        ? "bg-green-100 text-green-700"
                        : insight.impactScore >= 60
                          ? "bg-amber-100 text-amber-700"
                          : "bg-blue-100 text-blue-700"
                    )}
                  >
                    {insight.impactScore}
                  </div>
                  <div className="flex-1">
                    <div className="font-medium">{insight.type.replace(/_/g, " ")}</div>
                    <div className="text-xs text-muted-foreground">
                      Impact Score: {insight.impactScore}
                    </div>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        {/* Top Campaigns */}
        <Card className="border-border/60">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Top Campaigns</CardTitle>
              <CardDescription>Highest-spend campaigns over the last 7 days</CardDescription>
            </div>
            <Button variant="ghost" size="sm" asChild>
              <Link href="/dashboard/analytics">View All</Link>
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {topCampaigns.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                <p>No campaign metrics synced yet.</p>
                <p className="mt-1">
                  Add a client and connect an ad account or import metrics to see live performance.
                </p>
                <Button variant="outline" size="sm" className="mt-4" asChild>
                  <Link href="/dashboard/clients">Connect Clients</Link>
                </Button>
              </div>
            ) : (
              topCampaigns.slice(0, 3).map((campaign, i) => (
                <div
                  key={`${campaign.platform}-${campaign.campaignId}`}
                  className="flex items-center justify-between rounded-lg border p-3"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                      {i + 1}
                    </div>
                    <div>
                      <div className="font-medium">
                        {campaign.campaignName || `Campaign ${campaign.campaignId}`}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {campaign.platform} · {formatCurrency(campaign.spend)}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-green-600">
                      {campaign.roas !== null ? `${campaign.roas.toFixed(2)}x` : "N/A"}
                    </div>
                    <div className="text-xs text-muted-foreground">ROAS</div>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </section>

      {/* Spend Trend Chart */}
      <section>
        <SpendTrendChart />
      </section>
    </div>
  );
}
