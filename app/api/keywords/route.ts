import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import {
  assertClientInAuthScope,
  createUserAuthContext,
} from "@/lib/auth/context";
import { canPerformAction } from "@/lib/auth/rbac";
import { ProviderApiError } from "@/lib/integrations/errors";
import { WORKFLOW_BUDGETS } from "@/lib/services/ai/router";
import { KeywordDiscoveryService } from "@/lib/services/keywords";
import { ProviderAuthService, SAFE_LINK_SELECT } from "@/lib/services/provider-auth";
import { QuotaService } from "@/lib/services/quotas";

const postKeywordSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("csv_import"),
    clientId: z.string().min(1),
    csvText: z.string().min(1),
    language: z.string().min(1).max(40).default("English"),
    geography: z.string().min(1).max(60).default("India"),
    currency: z.string().min(1).max(10).default("INR"),
    protectedBrandTerms: z.array(z.string().max(100)).max(50).optional(),
  }),
  z.object({
    mode: z.literal("google_search_terms"),
    clientId: z.string().min(1),
    adAccountLinkId: z.string().min(1),
    days: z.number().int().min(1).max(90).optional(),
    protectedBrandTerms: z.array(z.string().max(100)).max(50).optional(),
  }),
  z.object({
    mode: z.literal("google_planner"),
    clientId: z.string().min(1),
    adAccountLinkId: z.string().min(1),
    seedKeywords: z.array(z.string().min(1).max(120)).min(1).max(20),
    language: z.string().max(40).optional(),
    geography: z.string().max(60).optional(),
    protectedBrandTerms: z.array(z.string().max(100)).max(50).optional(),
  }),
  z.object({
    mode: z.literal("ai_expand"),
    clientId: z.string().min(1),
    seedKeywords: z.array(z.string().min(1).max(120)).min(1).max(20),
    language: z.string().max(40).optional(),
    geography: z.string().max(60).optional(),
    protectedBrandTerms: z.array(z.string().max(100)).max(50).optional(),
  }),
]);

const patchIdeaSchema = z.object({
  ideaId: z.string().min(1),
  status: z.enum(["ACTIVE", "APPROVED_NEGATIVE", "DISMISSED", "EXPORTED"]),
});

const LANGUAGE_ID_MAP: Record<string, string> = {
  english: "1000",
  hindi: "1023",
  tamil: "1130",
  telugu: "1131",
  bengali: "1056",
  marathi: "1101",
  spanish: "1003",
  french: "1002",
  german: "1001",
};

const GEO_TARGET_MAP: Record<string, string[]> = {
  india: ["2356"],
  "united states": ["2840"],
  usa: ["2840"],
  "united kingdom": ["2826"],
  uk: ["2826"],
  uae: ["2784"],
  singapore: ["2702"],
  australia: ["2036"],
  canada: ["2124"],
};

function resolveLanguageId(language?: string): string {
  if (!language) return "1000";
  const trimmed = language.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  return LANGUAGE_ID_MAP[trimmed.toLowerCase()] ?? "1000";
}

function resolveGeoTargetIds(geography?: string): string[] {
  if (!geography) return ["2356"];
  const trimmed = geography.trim();
  if (/^\d+$/.test(trimmed)) return [trimmed];
  return GEO_TARGET_MAP[trimmed.toLowerCase()] ?? [];
}

function formatYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, agencyId: true, role: true, isSuperAdmin: true },
  });
  if (!user?.agencyId) {
    return NextResponse.json({ error: "No agency found" }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const exportClusterId = searchParams.get("exportClusterId");

  if (exportClusterId) {
    const csv = await KeywordDiscoveryService.exportKeywordClusterCsv(
      exportClusterId,
      user.agencyId
    );
    if (!csv) {
      return NextResponse.json({ error: "Keyword cluster not found" }, { status: 404 });
    }
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="keywords-${exportClusterId}.csv"`,
      },
    });
  }

  const clientId = searchParams.get("clientId") || undefined;
  const authCtx = createUserAuthContext({
    userId: user.id,
    agencyId: user.agencyId,
    role: user.role,
    isSuperAdmin: user.isSuperAdmin,
  });

  if (clientId) {
    try {
      await assertClientInAuthScope(authCtx, clientId);
    } catch {
      return NextResponse.json({ error: "Client not found in agency" }, { status: 404 });
    }
  }

  const [clusters, googleLinks] = await Promise.all([
    KeywordDiscoveryService.listClusters(user.agencyId, clientId),
    prisma.adAccountLink.findMany({
      where: {
        agencyId: user.agencyId,
        provider: "GOOGLE",
        status: "CONNECTED",
        ...(clientId ? { clientId } : {}),
      },
      select: SAFE_LINK_SELECT,
      orderBy: { createdAt: "desc" },
    }),
  ]);

  return NextResponse.json({ clusters, googleLinks });
}

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, agencyId: true, role: true, isSuperAdmin: true },
  });
  if (!user?.agencyId) {
    return NextResponse.json({ error: "No agency found" }, { status: 400 });
  }

  let reservationId: string | undefined;
  try {
    const body = postKeywordSchema.parse(await request.json());

    const authCtx = createUserAuthContext({
      userId: user.id,
      agencyId: user.agencyId,
      role: user.role,
      isSuperAdmin: user.isSuperAdmin,
    });

    let client: { id: string; agencyId: string; name: string };
    try {
      client = await assertClientInAuthScope(authCtx, body.clientId);
    } catch {
      return NextResponse.json({ error: "Client not found in agency" }, { status: 404 });
    }

    if (!canPerformAction(user, "keywords:manage", client.agencyId)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (body.mode === "csv_import") {
      const result = await KeywordDiscoveryService.importSearchTermsCsv({
        agencyId: client.agencyId,
        clientId: client.id,
        userId: user.id,
        csvInput: body.csvText,
        language: body.language,
        geography: body.geography,
        currency: body.currency,
        protectedBrandTerms: body.protectedBrandTerms,
      });
      return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
    }

    if (body.mode === "google_search_terms" || body.mode === "google_planner") {
      const link = await prisma.adAccountLink.findFirst({
        where: {
          id: body.adAccountLinkId,
          agencyId: client.agencyId,
          clientId: client.id,
          provider: "GOOGLE",
        },
      });
      if (!link) {
        return NextResponse.json(
          { error: "Connected Google Ads account link not found for this client" },
          { status: 404 }
        );
      }

      const accessToken = await ProviderAuthService.ensureValidGoogleToken(link.authorizationId);

      if (body.mode === "google_search_terms") {
        const days = body.days ?? 30;
        const until = new Date();
        const since = new Date(until.getTime() - days * 24 * 60 * 60 * 1000);
        const result = await KeywordDiscoveryService.importGoogleSearchTerms({
          agencyId: client.agencyId,
          clientId: client.id,
          userId: user.id,
          adAccountLinkId: link.id,
          accessToken,
          customerId: link.externalAccountId,
          loginCustomerId: link.loginCustomerId ?? undefined,
          since: formatYmd(since),
          until: formatYmd(until),
          currency: link.currency ?? "INR",
          protectedBrandTerms: body.protectedBrandTerms,
        });
        return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
      }

      const result = await KeywordDiscoveryService.importGooglePlannerIdeas({
        agencyId: client.agencyId,
        clientId: client.id,
        adAccountLinkId: link.id,
        accessToken,
        customerId: link.externalAccountId,
        loginCustomerId: link.loginCustomerId ?? undefined,
        seedKeywords: body.seedKeywords,
        language: body.language,
        geography: body.geography,
        languageId: resolveLanguageId(body.language),
        geoTargetIds: resolveGeoTargetIds(body.geography),
        currency: link.currency ?? "INR",
        protectedBrandTerms: body.protectedBrandTerms,
      });

      return NextResponse.json(result, {
        status: result.available ? 201 : 200,
      });
    }

    // mode === "ai_expand"
    const quota = await QuotaService.reserveAiCredits({
      agencyId: client.agencyId,
      clientId: client.id,
      userId: user.id,
      workflowType: "keyword_discovery",
      creditUnits: WORKFLOW_BUDGETS.keyword_discovery.creditUnits,
    });
    if (!quota.allowed) {
      return NextResponse.json(
        { error: quota.reason },
        { status: quota.status, headers: quota.headers }
      );
    }
    reservationId = quota.reservationId;

    const result = await KeywordDiscoveryService.runDiscoveryJob({
      agencyId: client.agencyId,
      clientId: client.id,
      userId: user.id,
      seedKeywords: body.seedKeywords,
      language: body.language,
      geography: body.geography,
      reservationId,
      protectedBrandTerms: body.protectedBrandTerms,
    });

    return NextResponse.json(result, { status: 201, headers: quota.headers });
  } catch (error) {
    await QuotaService.releaseReservation(reservationId);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid keyword discovery request", details: error.flatten() },
        { status: 400 }
      );
    }
    if (error instanceof ProviderApiError) {
      return NextResponse.json(
        { error: error.message, kind: error.kind },
        { status: error.status }
      );
    }
    const message = error instanceof Error ? error.message : "Keyword operation failed";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!user?.agencyId || !canPerformAction(user, "keywords:manage", user.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const body = patchIdeaSchema.parse(await request.json());
    const updated = await KeywordDiscoveryService.updateIdeaStatus({
      ideaId: body.ideaId,
      agencyId: user.agencyId,
      userId: user.id,
      status: body.status,
    });

    if (!updated) {
      return NextResponse.json({ error: "Keyword idea not found" }, { status: 404 });
    }

    return NextResponse.json({ idea: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid keyword status update" }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to update keyword status" }, { status: 400 });
  }
}
