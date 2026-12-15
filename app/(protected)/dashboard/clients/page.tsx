"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Plus, Search, MoreHorizontal, Trash2, Upload, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Pagination } from "@/components/ui/pagination";
import { ClientForm } from "@/components/forms/client-form";
import { useToast } from "@/hooks/use-toast";
import { GOOGLE_ADS_SHEETS_SCRIPT_TEMPLATE } from "@/lib/integrations/import-templates";

interface AccountStatusMeta {
  id: string;
  lastSyncAt?: string | null;
  lastSyncStatus?: string | null;
  lastSyncError?: string | null;
}

interface Client {
  id: string;
  name: string;
  createdAt: string;
  metaAccount?: AccountStatusMeta & { accountId: string };
  googleAccount?: AccountStatusMeta & { customerId: string };
  _count: {
    reports: number;
    insights: number;
  };
}

interface ClientsResponse {
  clients: Client[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    pages: number;
  };
}

export default function ClientsPage() {
  const [clients, setClients] = useState<Client[]>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 10,
    total: 0,
    pages: 0,
  });
  const [search, setSearch] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [importClient, setImportClient] = useState<Client | null>(null);
  const [importPlatform, setImportPlatform] = useState<"GOOGLE" | "META">("META");
  const [importSourceType, setImportSourceType] = useState<"CSV_IMPORT" | "SHEETS_IMPORT">(
    "CSV_IMPORT"
  );
  const [importCurrency, setImportCurrency] = useState("INR");
  const [importCsvText, setImportCsvText] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const { toast } = useToast();

  const fetchClients = useCallback(
    async (page = 1, searchTerm = "") => {
      try {
        setIsLoading(true);
        const response = await fetch(
          `/api/clients?${new URLSearchParams({
            page: page.toString(),
            limit: "10",
            ...(searchTerm && { search: searchTerm }),
          })}`
        );

        if (!response.ok) {
          throw new Error("Failed to fetch clients");
        }

        const data: ClientsResponse = await response.json();
        setClients(data.clients);
        setPagination(data.pagination);
      } catch {
        toast({
          title: "Error",
          description: "Failed to load clients.",
          variant: "destructive",
        });
      } finally {
        setIsLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    fetchClients(1, search);
  }, [fetchClients, search]);

  const handleCreateClient = async (data: { name: string }) => {
    try {
      const response = await fetch("/api/clients", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(data),
      });

      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error ?? "Failed to create client");
      }

      toast({
        title: "Success",
        description: "Client created successfully.",
      });

      setShowCreateForm(false);
      fetchClients(pagination.page, search);
    } catch (error) {
      const message = (error as Error).message ?? "Failed to create client.";
      toast({
        title: "Error",
        description: message.includes("limit")
          ? "Client limit reached. Upgrade your plan to add more clients."
          : message,
        variant: "destructive",
      });
    }
  };

  const handleDeleteClient = async (clientId: string) => {
    if (!confirm("Are you sure you want to delete this client?")) {
      return;
    }

    try {
      const response = await fetch(`/api/clients/${clientId}`, {
        method: "DELETE",
      });

      if (!response.ok) {
        throw new Error("Failed to delete client");
      }

      toast({
        title: "Success",
        description: "Client deleted successfully.",
      });

      fetchClients(pagination.page, search);
    } catch {
      toast({
        title: "Error",
        description: "Failed to delete client.",
        variant: "destructive",
      });
    }
  };

  const handleSyncClient = async (clientId: string, days?: number) => {
    try {
      const response = await fetch(`/api/sync/clients/${clientId}`, {
        method: "POST",
        headers: days ? { "Content-Type": "application/json" } : undefined,
        body: days ? JSON.stringify({ days }) : undefined,
      });

      if (!response.ok && response.status !== 207) {
        throw new Error("Failed to sync client");
      }

      const summary = (await response.json()) as {
        syncedAt: string;
        meta: { synced: number; attempted: boolean; success: boolean; error?: string };
        google: { synced: number; attempted: boolean; success: boolean; error?: string };
      };

      const syncedParts = [
        summary.google.attempted ? `Google: ${summary.google.synced}` : "Google: not connected",
        summary.meta.attempted ? `Meta: ${summary.meta.synced}` : "Meta: not connected",
      ];
      const failureParts = [summary.google.error, summary.meta.error].filter(Boolean);

      toast({
        title: failureParts.length > 0 ? "Sync completed with warnings" : "Sync completed",
        description:
          failureParts.length > 0
            ? `${syncedParts.join(" · ")}. ${failureParts.join(" | ")}`
            : syncedParts.join(" · "),
      });
      fetchClients(pagination.page, search);
    } catch {
      toast({
        title: "Error",
        description: "Failed to sync client data.",
        variant: "destructive",
      });
    }
  };

  const handleCsvFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setImportCsvText(text);
  };

  const handleSubmitImport = async () => {
    if (!importClient || !importCsvText.trim()) {
      toast({
        title: "Missing CSV data",
        description: "Upload a CSV file or paste rows before importing.",
        variant: "destructive",
      });
      return;
    }

    try {
      setIsImporting(true);
      const response = await fetch(`/api/clients/${importClient.id}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: importPlatform,
          sourceType: importSourceType,
          defaultCurrency: importCurrency,
          csvText: importCsvText,
        }),
      });
      const payload = (await response.json()) as {
        imported?: number;
        skipped?: number;
        error?: string;
        dateRange?: { since: string; until: string } | null;
      };
      if (!response.ok) {
        throw new Error(payload.error || "Import failed");
      }
      toast({
        title: "Metrics imported",
        description: `Imported ${payload.imported ?? 0} rows (${payload.skipped ?? 0} skipped)${
          payload.dateRange ? ` covering ${payload.dateRange.since} to ${payload.dateRange.until}` : ""
        }.`,
      });
      setImportCsvText("");
      setImportClient(null);
    } catch (error) {
      toast({
        title: "Import failed",
        description: error instanceof Error ? error.message : "Could not import CSV.",
        variant: "destructive",
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleCopyGoogleScript = async () => {
    try {
      await navigator.clipboard.writeText(GOOGLE_ADS_SHEETS_SCRIPT_TEMPLATE);
      toast({
        title: "Script copied",
        description: "Paste into Google Ads -> Tools -> Bulk Actions -> Scripts.",
      });
    } catch {
      toast({
        title: "Copy failed",
        description: "Could not access clipboard.",
        variant: "destructive",
      });
    }
  };

  const handlePageChange = (page: number) => {
    fetchClients(page, search);
  };

  const formatSyncBadge = (account?: AccountStatusMeta) => {
    if (!account) return null;
    if (account.lastSyncStatus === "FAILED") {
      return `Failed${account.lastSyncError ? `: ${account.lastSyncError.slice(0, 40)}` : ""}`;
    }
    if (account.lastSyncAt) {
      return `Synced ${new Date(account.lastSyncAt).toLocaleDateString("en-IN")}`;
    }
    return "Not synced yet";
  };

  return (
    <div className="container mx-auto py-8">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Clients</h1>
          <p className="text-muted-foreground">
            Manage your agency&apos;s clients, ad accounts, and authorized CSV/Sheets imports.
          </p>
        </div>
        <Button onClick={() => setShowCreateForm(true)}>
          <Plus className="mr-2 h-4 w-4" />
          Add Client
        </Button>
      </div>

      {showCreateForm && (
        <div className="mb-8">
          <ClientForm onSubmit={handleCreateClient} submitLabel="Create Client" />
          <div className="mt-4 flex justify-end">
            <Button variant="outline" onClick={() => setShowCreateForm(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {importClient && (
        <Card className="mb-8 border-primary/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Upload className="h-5 w-5 text-primary" />
              Import Campaign Metrics for {importClient.name}
            </CardTitle>
            <CardDescription>
              Upload a native Google Ads or Meta Ads Manager CSV export (or Google Sheets CSV) to
              populate reports and analytics immediately without waiting on OAuth approvals.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-4">
              <label className="flex flex-col gap-1 text-sm">
                Platform
                <select
                  className="rounded-md border border-border bg-background px-3 py-2"
                  value={importPlatform}
                  onChange={(e) => setImportPlatform(e.target.value as "GOOGLE" | "META")}
                >
                  <option value="META">Meta Ads</option>
                  <option value="GOOGLE">Google Ads</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-sm">
                Source
                <select
                  className="rounded-md border border-border bg-background px-3 py-2"
                  value={importSourceType}
                  onChange={(e) =>
                    setImportSourceType(e.target.value as "CSV_IMPORT" | "SHEETS_IMPORT")
                  }
                >
                  <option value="CSV_IMPORT">Ads Manager CSV Export</option>
                  <option value="SHEETS_IMPORT">Google Sheets / Ads Script Export</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-sm">
                Currency
                <Input
                  value={importCurrency}
                  onChange={(e) => setImportCurrency(e.target.value.toUpperCase())}
                  className="w-24"
                  maxLength={5}
                />
              </label>

              <label className="flex flex-col gap-1 text-sm">
                Upload CSV File
                <Input type="file" accept=".csv,text/csv" onChange={handleCsvFileChange} />
              </label>
            </div>

            <textarea
              className="min-h-32 w-full rounded-md border border-border bg-background p-3 font-mono text-xs"
              placeholder="Or paste CSV rows here (must include Date/Day, Campaign, and Cost/Amount spent)..."
              value={importCsvText}
              onChange={(e) => setImportCsvText(e.target.value)}
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button variant="outline" size="sm" type="button" onClick={handleCopyGoogleScript}>
                <Copy className="mr-2 h-4 w-4" />
                Copy Read-Only Google Ads Script
              </Button>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setImportClient(null)}>
                  Cancel
                </Button>
                <Button onClick={handleSubmitImport} disabled={isImporting}>
                  {isImporting ? "Importing..." : "Import Metrics"}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>All Clients</CardTitle>
          <CardDescription>A list of all clients in your agency.</CardDescription>
          <div className="flex items-center space-x-2">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search clients..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="text-center py-8">Loading clients...</div>
          ) : clients.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              {search
                ? "No clients found matching your search."
                : "No clients yet. Add your first client above."}
            </div>
          ) : (
            <>
              <div className="space-y-4">
                {clients.map((client) => (
                  <div
                    key={client.id}
                    className="flex items-center justify-between p-4 border rounded-lg"
                  >
                    <div className="flex-1">
                      <h3 className="font-semibold">{client.name}</h3>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground mt-1">
                        <span>{client._count.reports} reports</span>
                        <span>{client._count.insights} insights</span>
                        <span
                          className={
                            client.googleAccount?.lastSyncStatus === "FAILED"
                              ? "text-destructive"
                              : client.googleAccount
                                ? "text-green-600"
                                : "text-muted-foreground"
                          }
                        >
                          {client.googleAccount
                            ? `Google (${formatSyncBadge(client.googleAccount)})`
                            : "Google: not connected"}
                        </span>
                        <span
                          className={
                            client.metaAccount?.lastSyncStatus === "FAILED"
                              ? "text-destructive"
                              : client.metaAccount
                                ? "text-blue-600"
                                : "text-muted-foreground"
                          }
                        >
                          {client.metaAccount
                            ? `Meta (${formatSyncBadge(client.metaAccount)})`
                            : "Meta: not connected"}
                        </span>
                      </div>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem asChild>
                          <Link href={`/api/integrations/google-ads/authorize?clientId=${client.id}`}>
                            {client.googleAccount ? "Reconnect Google Ads" : "Connect Google Ads"}
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <Link href={`/api/integrations/meta/authorize?clientId=${client.id}`}>
                            {client.metaAccount ? "Reconnect Meta Ads" : "Connect Meta Ads"}
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setImportClient(client)}>
                          <Upload className="mr-2 h-4 w-4" />
                          Import CSV / Sheets
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleSyncClient(client.id)}
                          disabled={!client.googleAccount && !client.metaAccount}
                        >
                          Sync data (7d)
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleSyncClient(client.id, 30)}
                          disabled={!client.googleAccount && !client.metaAccount}
                        >
                          Backfill 30 days
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-destructive"
                          onClick={() => handleDeleteClient(client.id)}
                        >
                          <Trash2 className="mr-2 h-4 w-4" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                ))}
              </div>
              <div className="mt-6">
                <Pagination
                  currentPage={pagination.page}
                  totalPages={pagination.pages}
                  onPageChange={handlePageChange}
                />
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
