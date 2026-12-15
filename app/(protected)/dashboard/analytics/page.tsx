"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  DollarSign,
  Eye,
  MousePointer,
  ShoppingCart,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

interface PlatformBreakdown {
  platform: "META" | "GOOGLE";
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number | null;
  roas: number | null;
  cpa: number | null;
}

interface AnalyticsOverviewResponse {
  days: number;
  summary: {
    spend: number;
    impressions: number;
    clicks: number;
    conversions: number;
    conversionValue: number | null;
    ctr: number;
    roas: number | null;
    cpa: number | null;
    spendChangePct: number | null;
    byPlatform: PlatformBreakdown[];
    attributionNotice: string;
  };
  topCampaigns: Array<{
    platform: "META" | "GOOGLE";
    campaignId: string;
    campaignName?: string | null;
    spend: number;
    impressions: number;
    clicks: number;
    conversions: number;
    conversionValue: number | null;
    roas: number | null;
    cpa: number | null;
  }>;
  platformTrend: Array<{
    date: string;
    google: number;
    meta: number;
  }>;
}

const RANGE_TO_DAYS: Record<string, number> = {
  "7d": 7,
  "14d": 14,
  "30d": 30,
  "90d": 90,
};

const formatCurrency = (value: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(value);

const formatCompact = (value: number) =>
  new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(value);

export default function AnalyticsPage() {
  const [dateRange, setDateRange] = useState("14d");
  const [data, setData] = useState<AnalyticsOverviewResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const days = RANGE_TO_DAYS[dateRange] ?? 14;

    async function load() {
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/analytics/overview?days=${days}`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error("Failed to load analytics");
        }
        const payload = (await res.json()) as AnalyticsOverviewResponse;
        setData(payload);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setError("Could not load analytics data.");
        }
      } finally {
        setIsLoading(false);
      }
    }

    load();
    return () => controller.abort();
  }, [dateRange]);

  const summary = data?.summary;
  const hasData = Boolean(
    summary &&
      (summary.spend > 0 ||
        summary.impressions > 0 ||
        summary.clicks > 0 ||
        (data?.topCampaigns.length ?? 0) > 0)
  );

  const channelData = (summary?.byPlatform ?? []).map((item) => ({
    name: item.platform === "GOOGLE" ? "Google Ads" : "Meta Ads",
    value: item.spend,
    color: item.platform === "GOOGLE" ? "#4285f4" : "#1877f2",
  }));

  return (
    <div className="container mx-auto py-8">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Analytics</h1>
          <p className="text-muted-foreground">
            Synced advertising performance across your agency&apos;s connected clients.
          </p>
        </div>
        <div className="flex gap-2">
          {["7d", "14d", "30d", "90d"].map((range) => (
            <Button
              key={range}
              variant={dateRange === range ? "default" : "outline"}
              size="sm"
              onClick={() => setDateRange(range)}
            >
              {range}
            </Button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <Card className="border-border/60">
          <CardContent className="py-12 text-center text-muted-foreground">
            Loading synced analytics...
          </CardContent>
        </Card>
      ) : error ? (
        <Card className="border-border/60">
          <CardContent className="py-12 text-center text-destructive">{error}</CardContent>
        </Card>
      ) : !hasData || !summary ? (
        <Card className="border-border/60">
          <CardHeader>
            <CardTitle>No synced campaign data yet</CardTitle>
            <CardDescription>
              No ad metrics were found for the last {RANGE_TO_DAYS[dateRange] ?? 14} days.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Connect a client&apos;s Google Ads or Meta Ads account (or upload authorized campaign
              exports) and run a sync to view real spend, conversions, CPA, and ROAS.
            </p>
            <Button asChild>
              <Link href="/dashboard/clients">Go to Clients</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-8">
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Card className="border-border/60">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Total Ad Spend</CardTitle>
                <DollarSign className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCurrency(summary.spend)}</div>
                <p className="text-xs text-muted-foreground">
                  {summary.spendChangePct === null
                    ? `Last ${data.days} days`
                    : `${summary.spendChangePct >= 0 ? "+" : ""}${summary.spendChangePct.toFixed(1)}% vs prior ${data.days} days`}
                </p>
              </CardContent>
            </Card>

            <Card className="border-border/60">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Impressions</CardTitle>
                <Eye className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCompact(summary.impressions)}</div>
                <p className="text-xs text-muted-foreground">Last {data.days} days</p>
              </CardContent>
            </Card>

            <Card className="border-border/60">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Clicks</CardTitle>
                <MousePointer className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCompact(summary.clicks)}</div>
                <p className="text-xs text-muted-foreground">CTR {summary.ctr.toFixed(2)}%</p>
              </CardContent>
            </Card>

            <Card className="border-border/60">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Conversions & ROAS</CardTitle>
                <ShoppingCart className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCompact(summary.conversions)}</div>
                <p className="text-xs text-muted-foreground">
                  CPA {summary.cpa !== null ? formatCurrency(summary.cpa) : "Unavailable"} · ROAS{" "}
                  {summary.roas !== null ? `${summary.roas.toFixed(2)}x` : "Unavailable"}
                </p>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="border-border/60">
              <CardHeader>
                <CardTitle>Daily Spend by Platform</CardTitle>
                <CardDescription>Actual synced spend across Google Ads and Meta Ads</CardDescription>
              </CardHeader>
              <CardContent className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.platformTrend}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" />
                    <YAxis />
                    <Tooltip />
                    <Legend />
                    <Area
                      type="monotone"
                      dataKey="google"
                      name="Google Ads"
                      stackId="1"
                      stroke="#4285f4"
                      fill="#4285f4"
                      fillOpacity={0.35}
                    />
                    <Area
                      type="monotone"
                      dataKey="meta"
                      name="Meta Ads"
                      stackId="1"
                      stroke="#1877f2"
                      fill="#1877f2"
                      fillOpacity={0.35}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card className="border-border/60">
              <CardHeader>
                <CardTitle>Channel Spend Share</CardTitle>
                <CardDescription>{summary.attributionNotice}</CardDescription>
              </CardHeader>
              <CardContent className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={channelData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      outerRadius={85}
                      label
                    >
                      {channelData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </div>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Top Campaigns</CardTitle>
              <CardDescription>
                Ranked by spend over the last {data.days} days. ROAS is shown only when attributed
                conversion value is present.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {data.topCampaigns.map((campaign) => (
                <div
                  key={`${campaign.platform}-${campaign.campaignId}`}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4"
                >
                  <div>
                    <div className="font-semibold">
                      {campaign.campaignName || `Campaign ${campaign.campaignId}`}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {campaign.platform} · Spend {formatCurrency(campaign.spend)} · Conversions{" "}
                      {campaign.conversions}
                    </div>
                  </div>
                  <div className="flex gap-6 text-right text-sm">
                    <div>
                      <div className="font-semibold">
                        {campaign.cpa !== null ? formatCurrency(campaign.cpa) : "Unavailable"}
                      </div>
                      <div className="text-xs text-muted-foreground">CPA</div>
                    </div>
                    <div>
                      <div className="font-semibold">
                        {campaign.roas !== null ? `${campaign.roas.toFixed(2)}x` : "Unavailable"}
                      </div>
                      <div className="text-xs text-muted-foreground">ROAS</div>
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
