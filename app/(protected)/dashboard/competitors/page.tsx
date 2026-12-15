"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Globe, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";

interface ResearchSource {
  id: string;
  sourceUrl: string;
  sourceTitle: string;
  quotedSnippet: string;
  retrievedAt: string;
}

interface ResearchBriefRow {
  id: string;
  clientId: string;
  topic: string;
  summary: string;
  hypotheses: string[] | null;
  createdAt: string;
  sources: ResearchSource[];
}

export default function CompetitorsPage() {
  const [clients, setClients] = useState<Array<{ id: string; name: string }>>([]);
  const [briefs, setBriefs] = useState<ResearchBriefRow[]>([]);
  const [selectedClient, setSelectedClient] = useState("");
  const [topic, setTopic] = useState("");
  const [urlsText, setUrlsText] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    async function load() {
      try {
        setIsLoading(true);
        const [clientsRes, briefsRes] = await Promise.all([
          fetch("/api/clients?limit=100"),
          fetch("/api/research"),
        ]);
        if (clientsRes.ok) {
          const cData = await clientsRes.json();
          const list = cData.clients ?? [];
          setClients(list);
          if (list[0]?.id) setSelectedClient(list[0].id);
        }
        if (briefsRes.ok) {
          const bData = await briefsRes.json();
          setBriefs(bData.briefs ?? []);
        }
      } finally {
        setIsLoading(false);
      }
    }
    load();
  }, []);

  const handleRunResearch = async (event: React.FormEvent) => {
    event.preventDefault();
    const sourceUrls = urlsText
      .split(/\r?\n/)
      .map((u) => u.trim())
      .filter(Boolean);

    if (!selectedClient || !topic.trim() || sourceUrls.length === 0) {
      toast({
        title: "Missing details",
        description: "Select a client, enter a topic, and add at least one public https:// URL.",
        variant: "destructive",
      });
      return;
    }

    try {
      setIsRunning(true);
      const res = await fetch("/api/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: selectedClient, topic, sourceUrls }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || "Research run failed");
      }
      setBriefs((prev) => [payload.brief, ...prev]);
      setTopic("");
      setUrlsText("");
      toast({
        title: "Research brief saved",
        description: "Verified citations captured and stored in this client workspace.",
      });
    } catch (error) {
      toast({
        title: "Research failed",
        description: error instanceof Error ? error.message : "Could not run sourced research.",
        variant: "destructive",
      });
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div className="container mx-auto py-8 space-y-8">
      <div>
        <h1 className="text-3xl font-bold">Sourced Market &amp; Competitor Research</h1>
        <p className="text-muted-foreground">
          Capture verifiable public competitor offers and landing pages with source URLs and
          retrieval timestamps—zero invented spend or ROAS estimates.
        </p>
      </div>

      <Card className="border-border/60">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Globe className="h-5 w-5 text-primary" />
            Run Sourced Research Brief
          </CardTitle>
          <CardDescription>
            Submit public competitor landing pages or official Ad Library / Transparency Center
            URLs (max 5 URLs per run; private/internal addresses are blocked).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleRunResearch} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Client
                <select
                  className="rounded-md border border-border bg-background px-3 py-2"
                  value={selectedClient}
                  onChange={(e) => setSelectedClient(e.target.value)}
                >
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Research Topic
                <Input
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder="e.g., Pune coaching landing page offers"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Public Source URLs (one per line)
              <textarea
                rows={3}
                className="w-full rounded-md border border-border bg-background p-3 font-mono text-xs"
                value={urlsText}
                onChange={(e) => setUrlsText(e.target.value)}
                placeholder="https://example.com/offer"
              />
            </label>

            <Button type="submit" disabled={isRunning || clients.length === 0}>
              {isRunning ? "Fetching & Citing Sources..." : "Create Sourced Brief"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="border-border/60">
        <CardHeader>
          <CardTitle>Saved Research Briefs</CardTitle>
          <CardDescription>
            Every finding links to its exact public source URL, title, snippet, and timestamp.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Loading briefs...</p>
          ) : briefs.length === 0 ? (
            <div className="flex items-start gap-3 rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <div>
                <p className="font-medium text-foreground">No sourced research briefs yet</p>
                <p className="mt-1">
                  Run your first client research brief above using approved public URLs. Uncited
                  competitor spend and market-share guesses are never generated.
                </p>
              </div>
            </div>
          ) : (
            briefs.map((brief) => (
              <div key={brief.id} className="rounded-lg border p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">{brief.topic}</h3>
                  <span className="text-xs text-muted-foreground">
                    {new Date(brief.createdAt).toLocaleString("en-IN")}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">{brief.summary}</p>
                <div className="space-y-2">
                  {brief.sources.map((src) => (
                    <div key={src.id} className="rounded border bg-muted/30 p-3 text-xs space-y-1">
                      <a
                        href={src.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-primary underline"
                      >
                        {src.sourceTitle}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      <p className="text-muted-foreground">&ldquo;{src.quotedSnippet}&rdquo;</p>
                      <p className="text-[11px] text-muted-foreground">
                        Retrieved {new Date(src.retrievedAt).toLocaleString("en-IN")}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
