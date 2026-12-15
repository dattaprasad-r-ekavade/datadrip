"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Link2,
  PlugZap,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlink,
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
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";

interface ClientSummary {
  id: string;
  name: string;
}

interface McpBinding {
  id: string;
  agencyId: string;
  connectionId: string;
  clientId: string;
  approvedResourceId: string | null;
  enabledTools: string[];
  createdAt: string;
}

interface McpConnectionDto {
  id: string;
  agencyId: string;
  name: string;
  serverUrl: string;
  serverOrigin: string;
  transportType: string;
  hasAuthConfigured: boolean;
  allowedTools: string[];
  toolClassifications: Record<string, "READ" | "WRITE">;
  allowWriteTools: boolean;
  version: number;
  status: string;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  bindings: McpBinding[];
}

interface InboundMcpToken {
  id: string;
  name: string;
  tokenPrefix: string;
  clientScopeMode: string;
  allowedClientIds: string[];
  allowedTools: string[];
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

const INBOUND_MCP_TOOLS: Array<{
  name: string;
  label: string;
  category: "Read" | "Draft";
}> = [
  { name: "list_clients", label: "List Clients", category: "Read" },
  { name: "get_client_metrics", label: "Get Client Metrics", category: "Read" },
  { name: "get_campaign_breakdown", label: "Get Campaign Breakdown", category: "Read" },
  { name: "list_reports", label: "List Reports", category: "Read" },
  { name: "list_insights", label: "List Insights", category: "Read" },
  { name: "get_brand_voice", label: "Get Brand Voice", category: "Read" },
  { name: "draft_ad_copy", label: "Draft Ad Copy", category: "Draft" },
  { name: "run_client_assessment", label: "Run Client Assessment", category: "Draft" },
  { name: "create_research_brief", label: "Create Research Brief", category: "Draft" },
];

function StatusBadge({ status }: { status: string }) {
  const styles =
    status === "ACTIVE"
      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      : status === "ERROR"
        ? "border-destructive/40 bg-destructive/10 text-destructive"
        : "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles}`}
    >
      {status}
    </span>
  );
}

export default function McpHubPage() {
  const [activeTab, setActiveTab] = useState<"inbound" | "outbound">("inbound");
  const [origin, setOrigin] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [clients, setClients] = useState<ClientSummary[]>([]);

  // Inbound MCP state
  const [tokens, setTokens] = useState<InboundMcpToken[]>([]);
  const [tokensEndpointMissing, setTokensEndpointMissing] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [tokenExpiryDays, setTokenExpiryDays] = useState("90");
  const [tokenScopeMode, setTokenScopeMode] = useState<"ALL_IN_AGENCY" | "RESTRICTED">(
    "RESTRICTED"
  );
  const [tokenClientIds, setTokenClientIds] = useState<string[]>([]);
  const [tokenTools, setTokenTools] = useState<string[]>([
    "list_clients",
    "get_client_metrics",
    "get_campaign_breakdown",
    "list_insights",
  ]);
  const [isCreatingToken, setIsCreatingToken] = useState(false);
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Outbound MCP state
  const [connections, setConnections] = useState<McpConnectionDto[]>([]);
  const [connName, setConnName] = useState("");
  const [connUrl, setConnUrl] = useState("");
  const [connBearer, setConnBearer] = useState("");
  const [connHeaderKey, setConnHeaderKey] = useState("");
  const [connHeaderValue, setConnHeaderValue] = useState("");
  const [isCreatingConn, setIsCreatingConn] = useState(false);
  const [busyConnId, setBusyConnId] = useState<string | null>(null);
  const [draftAllowedTools, setDraftAllowedTools] = useState<
    Record<string, string[]>
  >({});
  const [bindDrafts, setBindDrafts] = useState<
    Record<
      string,
      { clientId: string; approvedResourceId: string; enabledTools: string[] }
    >
  >({});

  const { toast } = useToast();

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin);
    }
  }, []);

  const loadAll = useCallback(async () => {
    try {
      setIsLoading(true);
      const [clientsRes, connectionsRes, tokensRes] = await Promise.all([
        fetch("/api/clients?limit=100"),
        fetch("/api/mcp/connections"),
        fetch("/api/mcp/tokens"),
      ]);

      let loadedClients: ClientSummary[] = [];
      if (clientsRes.ok) {
        const cData = (await clientsRes.json()) as { clients?: ClientSummary[] };
        loadedClients = cData.clients ?? [];
        setClients(loadedClients);
      }

      if (connectionsRes.ok) {
        const connData = (await connectionsRes.json()) as {
          connections?: McpConnectionDto[];
        };
        const list = connData.connections ?? [];
        setConnections(list);

        const nextAllowed: Record<string, string[]> = {};
        const nextBindings: Record<
          string,
          { clientId: string; approvedResourceId: string; enabledTools: string[] }
        > = {};

        for (const conn of list) {
          nextAllowed[conn.id] = [...conn.allowedTools];
          nextBindings[conn.id] = {
            clientId: loadedClients[0]?.id ?? "",
            approvedResourceId: "",
            enabledTools: [...conn.allowedTools],
          };
        }
        setDraftAllowedTools(nextAllowed);
        setBindDrafts(nextBindings);
      }

      if (tokensRes.status === 404) {
        setTokensEndpointMissing(true);
      } else if (tokensRes.ok) {
        setTokensEndpointMissing(false);
        const tData = (await tokensRes.json()) as { tokens?: InboundMcpToken[] };
        setTokens(tData.tokens ?? []);
      }
    } catch {
      toast({
        title: "Error",
        description: "Failed to load MCP Hub configuration.",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
      toast({ title: "Copied", description: "Copied to clipboard." });
    } catch {
      toast({
        title: "Copy failed",
        description: "Please copy the text manually.",
        variant: "destructive",
      });
    }
  };

  const inboundEndpointUrl = `${origin}/api/mcp`;
  const oauthDiscoveryUrl = `${origin}/.well-known/oauth-protected-resource`;

  const clientConfigSnippet = useMemo(() => {
    const bearer = newlyCreatedToken ?? "<YOUR_MCP_TOKEN>";
    return JSON.stringify(
      {
        mcpServers: {
          superadverts: {
            type: "http",
            url: inboundEndpointUrl || "/api/mcp",
            headers: {
              Authorization: `Bearer ${bearer}`,
            },
          },
        },
      },
      null,
      2
    );
  }, [inboundEndpointUrl, newlyCreatedToken]);

  const clientNameMap = useMemo(
    () => new Map(clients.map((c) => [c.id, c.name])),
    [clients]
  );

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) {
      toast({
        title: "Name required",
        description: "Enter a descriptive token name.",
        variant: "destructive",
      });
      return;
    }
    if (tokenScopeMode === "RESTRICTED" && tokenClientIds.length === 0) {
      toast({
        title: "Select at least one client",
        description:
          "Restricted tokens must target at least one client in your agency.",
        variant: "destructive",
      });
      return;
    }

    try {
      setIsCreatingToken(true);
      const res = await fetch("/api/mcp/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: tokenName.trim(),
          clientScopeMode: tokenScopeMode,
          allowedClientIds: tokenScopeMode === "ALL_IN_AGENCY" ? [] : tokenClientIds,
          allowedTools: tokenTools,
          expiresInDays: Number(tokenExpiryDays) || 90,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        rawToken?: string;
        plainToken?: string;
        token?: string | InboundMcpToken;
      };
      if (!res.ok) {
        throw new Error(payload.error ?? "Failed to create MCP token");
      }

      const revealed =
        payload.rawToken ??
        payload.plainToken ??
        (typeof payload.token === "string" ? payload.token : null);
      if (revealed) {
        setNewlyCreatedToken(revealed);
      }

      setTokenName("");
      await loadAll();
      toast({
        title: "Token created",
        description: "Copy the token now — it will not be shown again.",
      });
    } catch (err) {
      toast({
        title: "Error",
        description:
          err instanceof Error ? err.message : "Failed to create token",
        variant: "destructive",
      });
    } finally {
      setIsCreatingToken(false);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    try {
      let res = await fetch(`/api/mcp/tokens/${tokenId}`, {
        method: "DELETE",
      });
      if (res.status === 404 || res.status === 405) {
        res = await fetch(`/api/mcp/tokens?id=${encodeURIComponent(tokenId)}`, {
          method: "DELETE",
        });
      }
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(errBody.error ?? "Failed to revoke token");
      }
      await loadAll();
      toast({ title: "Token revoked" });
    } catch (err) {
      toast({
        title: "Error",
        description:
          err instanceof Error ? err.message : "Failed to revoke token",
        variant: "destructive",
      });
    }
  };

  const handleCreateConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connName.trim() || !connUrl.trim()) {
      toast({
        title: "Missing fields",
        description: "Connection name and HTTPS server URL are required.",
        variant: "destructive",
      });
      return;
    }

    const headers: Record<string, string> = {};
    if (connHeaderKey.trim() && connHeaderValue.trim()) {
      headers[connHeaderKey.trim()] = connHeaderValue.trim();
    }

    const authConfig =
      connBearer.trim() || Object.keys(headers).length > 0
        ? {
            ...(connBearer.trim() ? { bearerToken: connBearer.trim() } : {}),
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
          }
        : null;

    try {
      setIsCreatingConn(true);
      const res = await fetch("/api/mcp/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: connName.trim(),
          serverUrl: connUrl.trim(),
          authConfig,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(payload.error ?? "Failed to add MCP connector");
      }

      setConnName("");
      setConnUrl("");
      setConnBearer("");
      setConnHeaderKey("");
      setConnHeaderValue("");
      await loadAll();
      toast({
        title: "Connector added",
        description:
          "Run Test & Discover Tools to inspect and enable read-only tools.",
      });
    } catch (err) {
      toast({
        title: "Error",
        description:
          err instanceof Error ? err.message : "Failed to add connector",
        variant: "destructive",
      });
    } finally {
      setIsCreatingConn(false);
    }
  };

  const handleTestDiscover = async (connId: string) => {
    try {
      setBusyConnId(connId);
      const res = await fetch(`/api/mcp/connections/${connId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_discover" }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        protocolVersion?: string;
        discoveredTools?: Array<{ name: string }>;
      };

      await loadAll();

      if (!res.ok || !payload.ok) {
        throw new Error(payload.error ?? "Discovery failed");
      }

      toast({
        title: "Tools discovered",
        description: `Connected via MCP ${payload.protocolVersion ?? ""} (${payload.discoveredTools?.length ?? 0} tools found).`,
      });
    } catch (err) {
      toast({
        title: "Discovery failed",
        description:
          err instanceof Error ? err.message : "Failed to discover tools",
        variant: "destructive",
      });
    } finally {
      setBusyConnId(null);
    }
  };

  const handleSaveAllowlist = async (connId: string) => {
    const allowedTools = draftAllowedTools[connId] ?? [];
    try {
      setBusyConnId(connId);
      const res = await fetch(`/api/mcp/connections/${connId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowedTools }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(payload.error ?? "Failed to update tool allowlist");
      }
      await loadAll();
      toast({
        title: "Allowlist saved",
        description: "Enabled read-only tools updated.",
      });
    } catch (err) {
      toast({
        title: "Error",
        description:
          err instanceof Error ? err.message : "Failed to save allowlist",
        variant: "destructive",
      });
    } finally {
      setBusyConnId(null);
    }
  };

  const handleBindClient = async (connId: string) => {
    const draft = bindDrafts[connId];
    if (!draft?.clientId) {
      toast({
        title: "Select a client",
        description: "Choose a client to bind this connector to.",
        variant: "destructive",
      });
      return;
    }
    try {
      setBusyConnId(connId);
      const res = await fetch(`/api/mcp/connections/${connId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bind_client",
          clientId: draft.clientId,
          approvedResourceId: draft.approvedResourceId.trim() || null,
          enabledTools: draft.enabledTools,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(payload.error ?? "Failed to bind client");
      }
      await loadAll();
      toast({
        title: "Client bound",
        description: "Connector bound to client with read-only tool scope.",
      });
    } catch (err) {
      toast({
        title: "Error",
        description:
          err instanceof Error ? err.message : "Failed to bind client",
        variant: "destructive",
      });
    } finally {
      setBusyConnId(null);
    }
  };

  const handleUnbindClient = async (connId: string, clientId: string) => {
    try {
      setBusyConnId(connId);
      const res = await fetch(`/api/mcp/connections/${connId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unbind_client", clientId }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(payload.error ?? "Failed to unbind client");
      }
      await loadAll();
      toast({ title: "Client unbound" });
    } catch (err) {
      toast({
        title: "Error",
        description:
          err instanceof Error ? err.message : "Failed to unbind client",
        variant: "destructive",
      });
    } finally {
      setBusyConnId(null);
    }
  };

  const handleDeleteConnection = async (connId: string) => {
    try {
      setBusyConnId(connId);
      const res = await fetch(`/api/mcp/connections/${connId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(payload.error ?? "Failed to delete connector");
      }
      await loadAll();
      toast({ title: "Connector deleted" });
    } catch (err) {
      toast({
        title: "Error",
        description:
          err instanceof Error ? err.message : "Failed to delete connector",
        variant: "destructive",
      });
    } finally {
      setBusyConnId(null);
    }
  };

  return (
    <div className="container mx-auto space-y-6 py-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">MCP Hub</h1>
          <p className="text-sm text-muted-foreground">
            Manage inbound scoped MCP access for AI assistants and outbound
            read-only CRM/analytics connectors.
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-border bg-muted/40 p-1">
          <button
            type="button"
            onClick={() => setActiveTab("inbound")}
            className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              activeTab === "inbound"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <KeyRound className="h-4 w-4" />
            Inbound MCP Server
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("outbound")}
            className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              activeTab === "outbound"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <PlugZap className="h-4 w-4" />
            Outbound Connectors
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : activeTab === "inbound" ? (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Server className="h-5 w-5" />
                Inbound MCP Server Endpoints
              </CardTitle>
              <CardDescription>
                Connect Claude Desktop, Cursor, or any MCP 2025-11-25+ client
                using OAuth 2.1 or a scoped Bearer token.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Streamable HTTP MCP Endpoint</Label>
                  <div className="flex gap-2">
                    <Input readOnly value={inboundEndpointUrl} />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => copyText("endpoint", inboundEndpointUrl)}
                    >
                      {copiedKey === "endpoint" ? (
                        <Check className="h-4 w-4" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label>OAuth 2.1 Protected Resource Discovery</Label>
                  <div className="flex gap-2">
                    <Input readOnly value={oauthDiscoveryUrl} />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => copyText("oauth", oauthDiscoveryUrl)}
                    >
                      {copiedKey === "oauth" ? (
                        <Check className="h-4 w-4" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>Ready-to-Copy Client Config (JSON)</Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => copyText("snippet", clientConfigSnippet)}
                  >
                    <Copy className="mr-1.5 h-3.5 w-3.5" />
                    Copy JSON
                  </Button>
                </div>
                <pre className="overflow-x-auto rounded-md border bg-muted/50 p-3 text-xs">
                  {clientConfigSnippet}
                </pre>
              </div>
            </CardContent>
          </Card>

          {newlyCreatedToken && (
            <Card className="border-emerald-500/40 bg-emerald-500/5">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base text-emerald-700 dark:text-emerald-300">
                  <ShieldCheck className="h-5 w-5" />
                  Copy Your New MCP Token Now
                </CardTitle>
                <CardDescription>
                  For security, this secret is displayed only once and cannot be
                  recovered later.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex gap-2">
                <Input readOnly value={newlyCreatedToken} className="font-mono text-xs" />
                <Button
                  type="button"
                  onClick={() => copyText("newToken", newlyCreatedToken)}
                >
                  {copiedKey === "newToken" ? (
                    <Check className="mr-1.5 h-4 w-4" />
                  ) : (
                    <Copy className="mr-1.5 h-4 w-4" />
                  )}
                  Copy Token
                </Button>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Create Scoped MCP Token</CardTitle>
              <CardDescription>
                Restrict each token to specific clients and read/draft tools.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {tokensEndpointMissing ? (
                <p className="text-sm text-muted-foreground">
                  Inbound token API (`/api/mcp/tokens`) is not available yet.
                </p>
              ) : (
                <form onSubmit={handleCreateToken} className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="token-name">Token Name</Label>
                      <Input
                        id="token-name"
                        placeholder="e.g. Claude Desktop — Acme Account"
                        value={tokenName}
                        onChange={(e) => setTokenName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="token-expiry">Expiry (days)</Label>
                      <Input
                        id="token-expiry"
                        type="number"
                        min={1}
                        max={365}
                        value={tokenExpiryDays}
                        onChange={(e) => setTokenExpiryDays(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label>Client Scope</Label>
                    <div className="flex flex-wrap gap-4 text-sm">
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="scopeMode"
                          checked={tokenScopeMode === "RESTRICTED"}
                          onChange={() => setTokenScopeMode("RESTRICTED")}
                        />
                        Selected clients only
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="scopeMode"
                          checked={tokenScopeMode === "ALL_IN_AGENCY"}
                          onChange={() => setTokenScopeMode("ALL_IN_AGENCY")}
                        />
                        All clients in agency
                      </label>
                    </div>

                    {tokenScopeMode === "RESTRICTED" && (
                      <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-2 md:grid-cols-3">
                        {clients.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            No clients found in this agency.
                          </p>
                        ) : (
                          clients.map((client) => (
                            <label
                              key={client.id}
                              className="flex items-center gap-2 text-sm"
                            >
                              <input
                                type="checkbox"
                                checked={tokenClientIds.includes(client.id)}
                                onChange={(e) => {
                                  setTokenClientIds((prev) =>
                                    e.target.checked
                                      ? [...prev, client.id]
                                      : prev.filter((id) => id !== client.id)
                                  );
                                }}
                              />
                              <span className="truncate">{client.name}</span>
                            </label>
                          ))
                        )}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label>Allowed Read & Draft Tools</Label>
                    <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-2 md:grid-cols-3">
                      {INBOUND_MCP_TOOLS.map((tool) => (
                        <label
                          key={tool.name}
                          className="flex items-center justify-between gap-2 rounded px-2 py-1 text-sm hover:bg-muted/40"
                        >
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={tokenTools.includes(tool.name)}
                              onChange={(e) => {
                                setTokenTools((prev) =>
                                  e.target.checked
                                    ? [...prev, tool.name]
                                    : prev.filter((t) => t !== tool.name)
                                );
                              }}
                            />
                            <span>{tool.label}</span>
                          </span>
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {tool.category}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <Button type="submit" disabled={isCreatingToken}>
                    {isCreatingToken ? "Creating..." : "Create Scoped Token"}
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Active & Revoked Tokens</CardTitle>
              <CardDescription>
                Manage API tokens issued for external MCP clients.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {tokens.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No inbound MCP tokens issued yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {tokens.map((tok) => (
                    <div
                      key={tok.id}
                      className="flex flex-col justify-between gap-3 rounded-lg border p-3 sm:flex-row sm:items-center"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{tok.name}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                            {tok.tokenPrefix}...
                          </code>
                          <StatusBadge
                            status={tok.revokedAt ? "REVOKED" : "ACTIVE"}
                          />
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Scope:{" "}
                          {tok.clientScopeMode === "ALL_IN_AGENCY"
                            ? "All agency clients"
                            : `${tok.allowedClientIds.length} client(s)`}{" "}
                          • Tools: {tok.allowedTools.join(", ") || "None"} • Expires{" "}
                          {new Date(tok.expiresAt).toLocaleDateString()}
                        </p>
                      </div>
                      {!tok.revokedAt && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleRevokeToken(tok.id)}
                        >
                          <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                          Revoke
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Add Outbound HTTPS MCP Connector</CardTitle>
              <CardDescription>
                Connect external CRM, analytics, or attribution MCP servers.
                Only HTTPS public URLs are allowed, credentials are encrypted at
                rest, and write tools are disabled in automated workflows.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleCreateConnection} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="conn-name">Connector Name</Label>
                    <Input
                      id="conn-name"
                      placeholder="e.g. HubSpot CRM MCP"
                      value={connName}
                      onChange={(e) => setConnName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="conn-url">HTTPS Server URL</Label>
                    <Input
                      id="conn-url"
                      placeholder="https://mcp.example.com/mcp"
                      value={connUrl}
                      onChange={(e) => setConnUrl(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="conn-bearer">Bearer Token (optional)</Label>
                    <Input
                      id="conn-bearer"
                      type="password"
                      placeholder="Encrypted at rest"
                      value={connBearer}
                      onChange={(e) => setConnBearer(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="conn-header-k">
                      Custom Header Name (optional)
                    </Label>
                    <Input
                      id="conn-header-k"
                      placeholder="e.g. X-API-Key"
                      value={connHeaderKey}
                      onChange={(e) => setConnHeaderKey(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="conn-header-v">Custom Header Value</Label>
                    <Input
                      id="conn-header-v"
                      type="password"
                      placeholder="Secret value"
                      value={connHeaderValue}
                      onChange={(e) => setConnHeaderValue(e.target.value)}
                    />
                  </div>
                </div>

                <Button type="submit" disabled={isCreatingConn}>
                  {isCreatingConn ? "Saving..." : "Add Outbound Connector"}
                </Button>
              </form>
            </CardContent>
          </Card>

          {connections.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                No outbound MCP connectors configured yet. Add an HTTPS MCP
                server above to discover read-only tools and bind clients.
              </CardContent>
            </Card>
          ) : (
            connections.map((conn) => {
              const discoveredEntries = Object.entries(conn.toolClassifications);
              const allKnownToolNames = Array.from(
                new Set([
                  ...discoveredEntries.map(([name]) => name),
                  ...conn.allowedTools,
                ])
              );
              const currentAllowlist = draftAllowedTools[conn.id] ?? conn.allowedTools;
              const bindDraft = bindDrafts[conn.id] ?? {
                clientId: clients[0]?.id ?? "",
                approvedResourceId: "",
                enabledTools: conn.allowedTools,
              };
              const isBusy = busyConnId === conn.id;

              return (
                <Card key={conn.id}>
                  <CardHeader>
                    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <CardTitle>{conn.name}</CardTitle>
                          <StatusBadge status={conn.status} />
                          <span className="rounded border px-2 py-0.5 text-xs text-muted-foreground">
                            v{conn.version}
                          </span>
                          {conn.hasAuthConfigured && (
                            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                              Auth encrypted
                            </span>
                          )}
                        </div>
                        <CardDescription className="break-all">
                          {conn.serverUrl} ({conn.serverOrigin})
                          {conn.lastCheckedAt &&
                            ` • Checked ${new Date(conn.lastCheckedAt).toLocaleString()}`}
                        </CardDescription>
                        {conn.lastError && (
                          <p className="flex items-center gap-1.5 text-xs text-destructive">
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                            {conn.lastError}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => handleTestDiscover(conn.id)}
                        >
                          <RefreshCw
                            className={`mr-1.5 h-3.5 w-3.5 ${
                              isBusy ? "animate-spin" : ""
                            }`}
                          />
                          Test & Discover Tools
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => handleDeleteConnection(conn.id)}
                        >
                          <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                          Delete
                        </Button>
                      </div>
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-6">
                    {/* Tool allowlist */}
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <h3 className="text-sm font-semibold">
                            Read-Only Tool Allowlist
                          </h3>
                          <p className="text-xs text-muted-foreground">
                            Only READ-classified tools can be enabled. Mutating
                            WRITE tools are hard-blocked.
                          </p>
                        </div>
                        {allKnownToolNames.length > 0 && (
                          <Button
                            type="button"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => handleSaveAllowlist(conn.id)}
                          >
                            Save Allowlist
                          </Button>
                        )}
                      </div>

                      {allKnownToolNames.length === 0 ? (
                        <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                          No tools discovered yet. Click &ldquo;Test &amp;
                          Discover Tools&rdquo; to query the server.
                        </p>
                      ) : (
                        <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3">
                          {allKnownToolNames.map((toolName) => {
                            const classification =
                              conn.toolClassifications[toolName] ?? "READ";
                            const isWrite = classification === "WRITE";
                            const checked =
                              !isWrite && currentAllowlist.includes(toolName);

                            return (
                              <label
                                key={toolName}
                                className={`flex items-center justify-between gap-2 rounded border px-2.5 py-2 text-xs ${
                                  isWrite
                                    ? "cursor-not-allowed bg-muted/40 opacity-65"
                                    : "cursor-pointer hover:bg-muted/30"
                                }`}
                              >
                                <span className="flex items-center gap-2 truncate">
                                  <input
                                    type="checkbox"
                                    disabled={isWrite}
                                    checked={checked}
                                    onChange={(e) => {
                                      setDraftAllowedTools((prev) => {
                                        const current = prev[conn.id] ?? [];
                                        const next = e.target.checked
                                          ? Array.from(new Set([...current, toolName]))
                                          : current.filter((t) => t !== toolName);
                                        return { ...prev, [conn.id]: next };
                                      });
                                    }}
                                  />
                                  <span className="truncate font-mono">
                                    {toolName}
                                  </span>
                                </span>
                                <span
                                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                    isWrite
                                      ? "bg-destructive/15 text-destructive"
                                      : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  }`}
                                >
                                  {isWrite ? "WRITE (blocked)" : "READ"}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <Separator />

                    {/* Client bindings */}
                    <div className="space-y-3">
                      <div>
                        <h3 className="text-sm font-semibold">
                          Client Bindings (Per-Client Isolation)
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          Workflows can only query this connector for explicitly
                          bound clients and their enabled tools.
                        </p>
                      </div>

                      {conn.bindings.length > 0 && (
                        <div className="space-y-2">
                          {conn.bindings.map((binding) => (
                            <div
                              key={binding.id}
                              className="flex flex-col justify-between gap-2 rounded-md border bg-muted/20 p-2.5 text-xs sm:flex-row sm:items-center"
                            >
                              <div className="space-y-0.5">
                                <div className="font-medium">
                                  {clientNameMap.get(binding.clientId) ??
                                    binding.clientId}
                                </div>
                                <div className="text-muted-foreground">
                                  Tools:{" "}
                                  {binding.enabledTools.join(", ") || "None"}
                                  {binding.approvedResourceId
                                    ? ` • Resource: ${binding.approvedResourceId}`
                                    : ""}
                                </div>
                              </div>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={isBusy}
                                onClick={() =>
                                  handleUnbindClient(conn.id, binding.clientId)
                                }
                              >
                                <Unlink className="mr-1.5 h-3.5 w-3.5" />
                                Unbind
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}

                      {conn.allowedTools.length > 0 && clients.length > 0 ? (
                        <div className="space-y-3 rounded-md border p-3">
                          <div className="grid gap-3 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label className="text-xs">Client</Label>
                              <select
                                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm"
                                value={bindDraft.clientId}
                                onChange={(e) => {
                                  const nextClientId = e.target.value;
                                  setBindDrafts((prev) => ({
                                    ...prev,
                                    [conn.id]: {
                                      ...bindDraft,
                                      clientId: nextClientId,
                                    },
                                  }));
                                }}
                              >
                                {clients.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">
                                Approved External Resource ID (optional)
                              </Label>
                              <Input
                                placeholder="e.g. crm-portal-4821"
                                value={bindDraft.approvedResourceId}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setBindDrafts((prev) => ({
                                    ...prev,
                                    [conn.id]: {
                                      ...bindDraft,
                                      approvedResourceId: val,
                                    },
                                  }));
                                }}
                              />
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-3">
                            {conn.allowedTools.map((tool) => (
                              <label
                                key={tool}
                                className="flex items-center gap-1.5 text-xs"
                              >
                                <input
                                  type="checkbox"
                                  checked={bindDraft.enabledTools.includes(tool)}
                                  onChange={(e) => {
                                    const nextTools = e.target.checked
                                      ? Array.from(
                                          new Set([
                                            ...bindDraft.enabledTools,
                                            tool,
                                          ])
                                        )
                                      : bindDraft.enabledTools.filter(
                                          (t) => t !== tool
                                        );
                                    setBindDrafts((prev) => ({
                                      ...prev,
                                      [conn.id]: {
                                        ...bindDraft,
                                        enabledTools: nextTools,
                                      },
                                    }));
                                  }}
                                />
                                <span className="font-mono">{tool}</span>
                              </label>
                            ))}
                          </div>

                          <Button
                            type="button"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => handleBindClient(conn.id)}
                          >
                            <Link2 className="mr-1.5 h-3.5 w-3.5" />
                            Bind Client
                          </Button>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Enable at least one READ tool in the allowlist above
                          and ensure your agency has clients before binding.
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
