"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Search,
  Sparkles,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";

interface ClientOption {
  id: string;
  name: string;
}

interface GoogleLinkOption {
  id: string;
  clientId: string;
  externalAccountId: string;
  accountName: string | null;
  currency: string | null;
}

interface KeywordIdeaRow {
  id: string;
  keyword: string;
  campaignName: string | null;
  adGroupName: string | null;
  intent: string;
  matchTypeSuggestion: string;
  metricsSource:
    | "SEARCH_TERM_CSV"
    | "GOOGLE_SEARCH_TERM_API"
    | "GOOGLE_KEYWORD_PLANNER"
    | "AI_EXPANSION"
    | string;
  impressions: number | null;
  clicks: number | null;
  spendMicros: number | null;
  conversions: string | number | null;
  avgMonthlySearches: number | null;
  competitionIndex: number | null;
  lowTopOfPageBidMicros: number | null;
  highTopOfPageBidMicros: number | null;
  isNegativeCandidate: boolean;
  negativeReason: string | null;
  status: string;
}

interface KeywordClusterRow {
  id: string;
  clientId: string;
  name: string;
  intent: string;
  language: string;
  geography: string;
  createdAt: string;
  batch: {
    id: string;
    sourceType: string;
    language: string;
    geography: string;
    currency: string;
    rowCount: number;
    retrievedAt: string;
  } | null;
  ideas: KeywordIdeaRow[];
}

const SOURCE_BADGE_MAP: Record<
  string,
  { label: string; className: string }
> = {
  SEARCH_TERM_CSV: {
    label: "CSV Observed",
    className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  },
  GOOGLE_SEARCH_TERM_API: {
    label: "Google API",
    className: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30",
  },
  GOOGLE_KEYWORD_PLANNER: {
    label: "Planner Estimate",
    className: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  },
  AI_EXPANSION: {
    label: "AI Idea — Volume Unavailable",
    className: "bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30",
  },
};

function formatCurrencyMicros(micros: number | null | undefined, currency = "INR"): string {
  if (micros === null || micros === undefined) return "—";
  const value = micros / 1_000_000;
  const symbol = currency === "USD" ? "$" : currency === "EUR" ? "€" : "₹";
  return `${symbol}${value.toFixed(2)}`;
}

export default function KeywordsPage() {
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [selectedClient, setSelectedClient] = useState("");
  const [clusters, setClusters] = useState<KeywordClusterRow[]>([]);
  const [googleLinks, setGoogleLinks] = useState<GoogleLinkOption[]>([]);
  const [selectedGoogleLink, setSelectedGoogleLink] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  // CSV Import state
  const [csvText, setCsvText] = useState("");
  const [language, setLanguage] = useState("English");
  const [geography, setGeography] = useState("India");
  const [currency, setCurrency] = useState("INR");
  const [protectedBrandInput, setProtectedBrandInput] = useState("");
  const [isImportingCsv, setIsImportingCsv] = useState(false);

  // AI / Planner Expansion state
  const [seedKeywordsInput, setSeedKeywordsInput] = useState("");
  const [isExpandingAi, setIsExpandingAi] = useState(false);
  const [isRunningGoogleSync, setIsRunningGoogleSync] = useState(false);
  const [plannerFallback, setPlannerFallback] = useState<{
    reason: string;
    requestId: string | null;
  } | null>(null);

  const { toast } = useToast();

  const protectedBrandTerms = useMemo(
    () =>
      protectedBrandInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    [protectedBrandInput]
  );

  const activeLoadRef = useRef<{ seq: number; controller: AbortController | null }>({
    seq: 0,
    controller: null,
  });

  const loadKeywordsForClient = useCallback(
    async (clientId: string) => {
      activeLoadRef.current.controller?.abort();
      const seq = activeLoadRef.current.seq + 1;
      const controller = new AbortController();
      activeLoadRef.current = { seq, controller };

      if (!clientId) {
        setClusters([]);
        setGoogleLinks([]);
        setSelectedGoogleLink("");
        return;
      }

      try {
        const res = await fetch(`/api/keywords?clientId=${encodeURIComponent(clientId)}`, {
          signal: controller.signal,
        });
        if (activeLoadRef.current.seq !== seq) return;
        if (!res.ok) {
          setClusters([]);
          setGoogleLinks([]);
          setSelectedGoogleLink("");
          toast({
            title: "Failed to load keywords",
            description: `Could not load keyword data (HTTP ${res.status}).`,
            variant: "destructive",
          });
          return;
        }
        const data = await res.json();
        if (activeLoadRef.current.seq !== seq) return;
        setClusters(data.clusters ?? []);
        const links: GoogleLinkOption[] = data.googleLinks ?? [];
        setGoogleLinks(links);
        setSelectedGoogleLink((prev) =>
          links.some((l) => l.id === prev) ? prev : (links[0]?.id ?? "")
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (activeLoadRef.current.seq !== seq) return;
        setClusters([]);
        setGoogleLinks([]);
        setSelectedGoogleLink("");
        toast({
          title: "Error loading keywords",
          description: "Network error while loading client keyword clusters.",
          variant: "destructive",
        });
      }
    },
    [toast]
  );

  useEffect(() => {
    async function init() {
      try {
        setIsLoading(true);
        const clientsRes = await fetch("/api/clients?limit=100");
        if (clientsRes.ok) {
          const data = await clientsRes.json();
          const list: ClientOption[] = data.clients ?? [];
          setClients(list);
          if (list[0]?.id) {
            setSelectedClient(list[0].id);
            await loadKeywordsForClient(list[0].id);
          }
        }
      } finally {
        setIsLoading(false);
      }
    }
    init();
  }, [loadKeywordsForClient]);

  const handleClientChange = async (nextClientId: string) => {
    // L1: Clear previous client state immediately before fetching
    setSelectedClient(nextClientId);
    setClusters([]);
    setGoogleLinks([]);
    setSelectedGoogleLink("");
    setPlannerFallback(null);
    setIsLoading(true);
    try {
      await loadKeywordsForClient(nextClientId);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCsvFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast({
        title: "CSV file too large",
        description: "Maximum search-term CSV size is 2MB.",
        variant: "destructive",
      });
      return;
    }
    const text = await file.text();
    setCsvText(text);
    toast({
      title: "CSV loaded",
      description: `Loaded ${file.name} (${Math.round(file.size / 1024)} KB). Click Import Search Terms to process.`,
    });
  };

  const handleImportCsv = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedClient || !csvText.trim()) {
      toast({
        title: "Missing CSV data",
        description: "Select a client and upload or paste a Search Terms CSV.",
        variant: "destructive",
      });
      return;
    }

    try {
      setIsImportingCsv(true);
      const res = await fetch("/api/keywords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "csv_import",
          clientId: selectedClient,
          csvText,
          language,
          geography,
          currency,
          protectedBrandTerms,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || "CSV import failed");
      }

      toast({
        title: payload.deduplicated ? "Duplicate CSV skipped" : "Search terms imported",
        description: payload.deduplicated
          ? "Identical CSV was already imported for this client; showing existing clusters."
          : `Clustered ${payload.ideaCount} search terms into ${payload.clusterIds?.length ?? 0} intent groups.`,
      });
      setCsvText("");
      await loadKeywordsForClient(selectedClient);
    } catch (error) {
      toast({
        title: "Import failed",
        description: error instanceof Error ? error.message : "Could not parse search terms CSV.",
        variant: "destructive",
      });
    } finally {
      setIsImportingCsv(false);
    }
  };

  const parseSeeds = () =>
    seedKeywordsInput
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const handleAiExpand = async (event: React.FormEvent) => {
    event.preventDefault();
    const seedKeywords = parseSeeds();
    if (!selectedClient || seedKeywords.length === 0) {
      toast({
        title: "Missing seed keywords",
        description: "Select a client and enter at least one seed keyword.",
        variant: "destructive",
      });
      return;
    }

    try {
      setIsExpandingAi(true);
      const res = await fetch("/api/keywords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "ai_expand",
          clientId: selectedClient,
          seedKeywords,
          language,
          geography,
          protectedBrandTerms,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || "AI keyword expansion failed");
      }

      toast({
        title: payload.cacheHit ? "AI expansion loaded from cache (0 credits)" : "AI keyword ideas generated",
        description: `Created ${payload.ideaCount} keyword ideas across ${payload.clusterIds?.length ?? 0} intent clusters. Volumes are marked Unavailable.`,
      });
      await loadKeywordsForClient(selectedClient);
    } catch (error) {
      toast({
        title: "AI expansion failed",
        description: error instanceof Error ? error.message : "Could not expand seed keywords.",
        variant: "destructive",
      });
    } finally {
      setIsExpandingAi(false);
    }
  };

  const handleGoogleSearchTerms = async () => {
    if (!selectedClient || !selectedGoogleLink) return;
    try {
      setIsRunningGoogleSync(true);
      const res = await fetch("/api/keywords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "google_search_terms",
          clientId: selectedClient,
          adAccountLinkId: selectedGoogleLink,
          days: 30,
          protectedBrandTerms,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || "Google search terms fetch failed");
      }
      toast({
        title: "Google Search Terms synced",
        description: `Processed ${payload.ideaCount} search terms from Google Ads.`,
      });
      await loadKeywordsForClient(selectedClient);
    } catch (error) {
      toast({
        title: "Google Search Terms failed",
        description: error instanceof Error ? error.message : "Could not sync search terms.",
        variant: "destructive",
      });
    } finally {
      setIsRunningGoogleSync(false);
    }
  };

  const handleGooglePlanner = async () => {
    const seedKeywords = parseSeeds();
    if (!selectedClient || !selectedGoogleLink || seedKeywords.length === 0) {
      toast({
        title: "Seed keywords required",
        description: "Enter seed keywords in the expansion panel before calling Google Keyword Planner.",
        variant: "destructive",
      });
      return;
    }

    try {
      setIsRunningGoogleSync(true);
      setPlannerFallback(null);
      const res = await fetch("/api/keywords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "google_planner",
          clientId: selectedClient,
          adAccountLinkId: selectedGoogleLink,
          seedKeywords,
          language,
          geography,
          protectedBrandTerms,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || "Keyword Planner request failed");
      }

      if (payload.available === false) {
        setPlannerFallback({
          reason: payload.reason ?? "PLANNING_UNAVAILABLE_USE_CSV",
          requestId: payload.requestId ?? null,
        });
        toast({
          title: "Keyword Planner unavailable on current token tier",
          description: "Switched to Search Terms CSV Import & AI Expansion fallback.",
        });
        return;
      }

      toast({
        title: "Planner estimates imported",
        description: `Imported ${payload.ideaCount} keyword ideas with Planner volume & bid ranges.`,
      });
      await loadKeywordsForClient(selectedClient);
    } catch (error) {
      toast({
        title: "Google Planner error",
        description: error instanceof Error ? error.message : "Failed to query Keyword Planner.",
        variant: "destructive",
      });
    } finally {
      setIsRunningGoogleSync(false);
    }
  };

  const handleUpdateIdeaStatus = async (
    ideaId: string,
    status: "APPROVED_NEGATIVE" | "DISMISSED" | "ACTIVE"
  ) => {
    try {
      const res = await fetch("/api/keywords", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ideaId, status }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || "Status update failed");
      }
      setClusters((prev) =>
        prev.map((cluster) => ({
          ...cluster,
          ideas: cluster.ideas.map((idea) =>
            idea.id === ideaId ? { ...idea, status: payload.idea.status } : idea
          ),
        }))
      );
      toast({
        title: "Keyword updated",
        description: `Marked keyword status as ${status}.`,
      });
    } catch (error) {
      toast({
        title: "Update failed",
        description: error instanceof Error ? error.message : "Could not update keyword status.",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="container mx-auto py-8 space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Keyword &amp; Search-Term Discovery Studio</h1>
          <p className="text-muted-foreground">
            Mine negative keywords, cluster search intent, and separate observed CSV/API metrics
            from unquantified AI keyword ideas.
          </p>
        </div>

        <label className="flex flex-col gap-1.5 text-sm font-medium min-w-[240px]">
          Client Workspace
          <select
            className="rounded-md border border-border bg-background px-3 py-2"
            value={selectedClient}
            onChange={(e) => handleClientChange(e.target.value)}
          >
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {plannerFallback && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="space-y-1">
            <p className="font-semibold text-foreground">
              Google Keyword Planner unavailable ({plannerFallback.reason})
            </p>
            <p className="text-muted-foreground">
              Your connected Google Ads Developer Token is on Explorer / unapproved planning tier.
              Use the <strong>Search-Term CSV Upload</strong> or <strong>AI Keyword Expansion</strong>{" "}
              below—existing campaign search terms and negative-keyword mining work with zero
              Planner dependency.
              {plannerFallback.requestId ? ` (Diagnostic Request ID: ${plannerFallback.requestId})` : ""}
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* CSV Upload Card */}
        <Card className="border-border/60">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-primary" />
              Search-Term CSV Upload
            </CardTitle>
            <CardDescription>
              Supports Google Ads UTF-8 / UTF-16 exports, preamble rows, localized currency (₹/$),
              and automatic PII redaction (max 2MB / 5,000 rows).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleImportCsv} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Language
                  <Input
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    placeholder="English"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Geography
                  <Input
                    value={geography}
                    onChange={(e) => setGeography(e.target.value)}
                    placeholder="India"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Currency
                  <Input
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    placeholder="INR"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1 text-xs font-medium">
                Protected Brand Terms (comma-separated — never flagged as negatives)
                <Input
                  value={protectedBrandInput}
                  onChange={(e) => setProtectedBrandInput(e.target.value)}
                  placeholder="e.g., DataDrip, Acme Clinic"
                />
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium">
                Upload CSV File (.csv)
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCsvFileUpload}
                  className="block w-full text-xs file:mr-3 file:rounded-md file:border file:border-border file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium"
                />
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium">
                Or Paste CSV Content
                <textarea
                  rows={5}
                  className="w-full rounded-md border border-border bg-background p-3 font-mono text-xs"
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder={`Search term,Campaign,Ad group,Impr.,Clicks,Cost,Conversions\nbest crm software india,Search - Core,CRM,420,28,₹1,450.00,3.5`}
                />
              </label>

              <Button type="submit" disabled={isImportingCsv || !selectedClient}>
                {isImportingCsv ? "Parsing & Clustering..." : "Import Search Terms CSV"}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* AI Expansion & Google API Card */}
        <Card className="border-border/60">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-primary" />
              AI Keyword Expansion &amp; Google Ads Live Pull
            </CardTitle>
            <CardDescription>
              Expand seed keywords into intent clusters (AI ideas clearly mark volume as{" "}
              <strong>Unavailable</strong>) or sync connected Google Ads accounts.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <form onSubmit={handleAiExpand} className="space-y-4">
              <label className="flex flex-col gap-1 text-xs font-medium">
                Seed Keywords (comma or newline separated)
                <textarea
                  rows={4}
                  className="w-full rounded-md border border-border bg-background p-3 text-sm"
                  value={seedKeywordsInput}
                  onChange={(e) => setSeedKeywordsInput(e.target.value)}
                  placeholder="dental implant clinic pune, root canal cost"
                />
              </label>

              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={isExpandingAi || !selectedClient}>
                  {isExpandingAi ? "Expanding..." : "Run AI Keyword Expansion"}
                </Button>
                {googleLinks.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isRunningGoogleSync || !selectedGoogleLink}
                    onClick={handleGooglePlanner}
                  >
                    {isRunningGoogleSync ? "Querying..." : "Try Google Keyword Planner"}
                  </Button>
                )}
              </div>
            </form>

            {googleLinks.length > 0 && (
              <div className="rounded-lg border border-border/60 bg-muted/20 p-4 space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Connected Google Ads Account
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <select
                    className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                    value={selectedGoogleLink}
                    onChange={(e) => setSelectedGoogleLink(e.target.value)}
                  >
                    {googleLinks.map((link) => (
                      <option key={link.id} value={link.id}>
                        {link.accountName || link.externalAccountId} ({link.externalAccountId})
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={isRunningGoogleSync}
                    onClick={handleGoogleSearchTerms}
                  >
                    <Search className="mr-1.5 h-3.5 w-3.5" />
                    Sync 30d Search Terms
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Clusters List */}
      <div className="space-y-4">
        <h2 className="text-xl font-semibold">Intent Clusters &amp; Negative-Keyword Queue</h2>

        {isLoading ? (
          <Card>
            <CardContent className="py-8 text-center text-sm text-muted-foreground">
              Loading keyword clusters...
            </CardContent>
          </Card>
        ) : clusters.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-sm text-muted-foreground">
              No keyword clusters yet for this client. Import a Search Terms CSV or run AI Keyword
              Expansion above.
            </CardContent>
          </Card>
        ) : (
          clusters.map((cluster) => {
            const primarySource = cluster.ideas[0]?.metricsSource ?? "AI_EXPANSION";
            const badge = SOURCE_BADGE_MAP[primarySource] ?? {
              label: primarySource,
              className: "bg-muted text-foreground border-border",
            };
            const topKeywordsForCopy = cluster.ideas
              .filter((i) => !i.isNegativeCandidate && i.status !== "DISMISSED")
              .slice(0, 6)
              .map((i) => i.keyword)
              .join(", ");
            const clusterCurrency = cluster.batch?.currency ?? currency;

            return (
              <Card key={cluster.id} className="border-border/60">
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-lg">{cluster.name}</CardTitle>
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <CardDescription>
                      {cluster.ideas.length} keyword(s) · {cluster.language} · {cluster.geography} ·{" "}
                      {new Date(cluster.createdAt).toLocaleString("en-IN")}
                    </CardDescription>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" asChild>
                      <a href={`/api/keywords?exportClusterId=${encodeURIComponent(cluster.id)}`}>
                        <Download className="mr-1.5 h-3.5 w-3.5" />
                        Export CSV
                      </a>
                    </Button>
                    {topKeywordsForCopy && (
                      <Button size="sm" asChild>
                        <Link
                          href={`/dashboard/copywriting?clientId=${encodeURIComponent(
                            cluster.clientId
                          )}&keywords=${encodeURIComponent(topKeywordsForCopy)}`}
                        >
                          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                          Draft Ad Copy
                        </Link>
                      </Button>
                    )}
                  </div>
                </CardHeader>

                <CardContent>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-left text-xs text-muted-foreground">
                          <th className="pb-2 pr-3 font-medium">Keyword / Search Term</th>
                          <th className="pb-2 pr-3 font-medium">Match</th>
                          <th className="pb-2 pr-3 font-medium">Source</th>
                          <th className="pb-2 pr-3 font-medium">Metrics / Volume</th>
                          <th className="pb-2 pr-3 font-medium">Status</th>
                          <th className="pb-2 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/50">
                        {cluster.ideas.map((idea) => {
                          const ideaBadge = SOURCE_BADGE_MAP[idea.metricsSource] ?? badge;
                          const isAi = idea.metricsSource === "AI_EXPANSION";
                          const isPlanner = idea.metricsSource === "GOOGLE_KEYWORD_PLANNER";

                          return (
                            <tr key={idea.id} className="align-top">
                              <td className="py-2.5 pr-3">
                                <div className="font-medium">{idea.keyword}</div>
                                {(idea.campaignName || idea.adGroupName) && (
                                  <div className="text-xs text-muted-foreground">
                                    {[idea.campaignName, idea.adGroupName].filter(Boolean).join(" / ")}
                                  </div>
                                )}
                                {idea.negativeReason && (
                                  <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                                    {idea.negativeReason}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-xs">
                                {idea.matchTypeSuggestion}
                              </td>
                              <td className="py-2.5 pr-3">
                                <span
                                  className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${ideaBadge.className}`}
                                >
                                  {ideaBadge.label}
                                </span>
                              </td>
                              <td className="py-2.5 pr-3 text-xs text-muted-foreground">
                                {isAi ? (
                                  <span>Unavailable</span>
                                ) : isPlanner ? (
                                  <span>
                                    Vol:{" "}
                                    {idea.avgMonthlySearches !== null
                                      ? idea.avgMonthlySearches.toLocaleString("en-IN")
                                      : "Unavailable"}{" "}
                                    · Bid:{" "}
                                    {formatCurrencyMicros(
                                      idea.lowTopOfPageBidMicros,
                                      clusterCurrency
                                    )}{" "}
                                    –{" "}
                                    {formatCurrencyMicros(
                                      idea.highTopOfPageBidMicros,
                                      clusterCurrency
                                    )}
                                  </span>
                                ) : (
                                  <span>
                                    Impr: {idea.impressions ?? "—"} · Clicks: {idea.clicks ?? "—"} ·
                                    Spend: {formatCurrencyMicros(idea.spendMicros, clusterCurrency)}{" "}
                                    · Conv: {idea.conversions ?? "—"}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 pr-3 text-xs font-medium">{idea.status}</td>
                              <td className="py-2.5 text-right">
                                <div className="inline-flex items-center gap-1">
                                  {(idea.isNegativeCandidate || cluster.intent === "NEGATIVE_CANDIDATE") && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() =>
                                        handleUpdateIdeaStatus(idea.id, "APPROVED_NEGATIVE")
                                      }
                                      disabled={idea.status === "APPROVED_NEGATIVE"}
                                    >
                                      <CheckCircle2 className="mr-1 h-3.5 w-3.5 text-emerald-600" />
                                      Approve Neg
                                    </Button>
                                  )}
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => handleUpdateIdeaStatus(idea.id, "DISMISSED")}
                                    disabled={idea.status === "DISMISSED"}
                                  >
                                    <XCircle className="mr-1 h-3.5 w-3.5 text-muted-foreground" />
                                    Dismiss
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
