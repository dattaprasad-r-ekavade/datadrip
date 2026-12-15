import { prisma } from "@/lib/prisma";
import { assertSafePublicUrl, safeFetchPublicPage } from "@/lib/security/ssrf";
import { ExternalEvidenceService } from "@/lib/services/evidence";
import { QuotaService } from "@/lib/services/quotas";
import type { McpTransportOptions } from "@/lib/mcp/client";

export interface SourcedFinding {
  claim: string;
  sourceUrl: string;
  sourceTitle: string;
  retrievedAt: string;
  quotedSnippet: string;
}

export class ResearchService {
  static async runSourcedBrief(input: {
    agencyId: string;
    clientId: string;
    userId?: string | null;
    topic: string;
    sourceUrls?: string[];
    useConnectors?: boolean;
    reservationId?: string;
    fetchFn?: typeof fetch;
    transportOptions?: McpTransportOptions;
  }) {
    const client = await prisma.client.findFirst({
      where: { id: input.clientId, agencyId: input.agencyId },
      select: { id: true },
    });
    if (!client) {
      throw new Error("Client does not belong to authorized agency");
    }

    const rawUrls = (input.sourceUrls ?? []).filter((u) => u.trim().length > 0);
    const useConnectors = input.useConnectors ?? rawUrls.length === 0;

    if (rawUrls.length === 0 && !useConnectors) {
      throw new Error("At least one sanctioned public source URL or bound MCP connector is required.");
    }

    // Validate every public URL up-front against SSRF rules before any network call
    const validatedUrls = rawUrls.slice(0, 5).map((u) => assertSafePublicUrl(u).toString());

    const fetchedSources: Array<{
      url: string;
      title: string;
      snippet: string;
      retrievedAt: Date;
    }> = [];
    const fetchErrors: string[] = [];

    for (const url of validatedUrls) {
      try {
        const page = await safeFetchPublicPage(url, { fetchFn: input.fetchFn });
        fetchedSources.push(page);
      } catch (err) {
        fetchErrors.push(err instanceof Error ? err.message : `Failed to fetch ${url}`);
      }
    }

    if (useConnectors) {
      const connectorEvidence = await ExternalEvidenceService.collectClientEvidence({
        agencyId: input.agencyId,
        clientId: input.clientId,
        workflow: "research",
        query: input.topic,
        transportOptions: input.transportOptions,
        userId: input.userId,
      });
      fetchErrors.push(...connectorEvidence.warnings);
      for (const item of connectorEvidence.items) {
        fetchedSources.push({
          url: item.sourceUri,
          title: item.sourceTitle,
          snippet: item.snippet,
          retrievedAt: new Date(item.retrievedAt),
        });
      }
    }

    if (fetchedSources.length === 0) {
      throw new Error(
        `Could not retrieve any valid public or connector sources${
          fetchErrors.length > 0 ? `: ${fetchErrors.join("; ")}` : "."
        }`
      );
    }

    const findings: SourcedFinding[] = fetchedSources.map((src) => ({
      claim: `Observed messaging on ${src.title}: ${src.snippet.slice(0, 200)}`,
      sourceUrl: src.url,
      sourceTitle: src.title,
      retrievedAt: src.retrievedAt.toISOString(),
      quotedSnippet: src.snippet,
    }));

    const hypotheses = [
      "Unverified hypothesis: Compare the observed headline offers and CTAs above against your client's landing page value proposition before launching an ad copy test.",
      "Note: Competitor ad spend, conversion rate, and ROAS cannot be inferred from public pages or ad libraries.",
    ];

    const sourceLabels = fetchedSources.map((s) => {
      try {
        return new URL(s.url).hostname || s.title;
      } catch {
        return s.title;
      }
    });

    const summary = `Compiled ${findings.length} sourced observation(s) for "${input.topic}" from ${sourceLabels.join(
      ", "
    )}.`;

    const brief = await prisma.researchBrief.create({
      data: {
        agencyId: input.agencyId,
        clientId: input.clientId,
        topic: input.topic,
        summary,
        findings: findings as unknown as object,
        hypotheses,
        status: "COMPLETED",
        createdById: input.userId ?? null,
        sources: {
          create: fetchedSources.map((src) => ({
            sourceUrl: src.url,
            sourceTitle: src.title,
            quotedSnippet: src.snippet,
            retrievedAt: src.retrievedAt,
          })),
        },
      },
      include: {
        sources: true,
      },
    });

    if (input.reservationId) {
      await QuotaService.finalizeReservation(input.reservationId, {
        workflowType: "research",
        externalApiCalls: fetchedSources.length,
      });
    }

    return { brief, fetchErrors };
  }

  static async listForAgency(agencyId: string, clientId?: string) {
    return prisma.researchBrief.findMany({
      where: {
        agencyId,
        ...(clientId ? { clientId } : {}),
      },
      include: {
        sources: true,
      },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
  }
}
