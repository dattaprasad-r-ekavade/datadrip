import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { MetricImportService } from "@/lib/services/import-metrics";
import { buildRateLimitHeaders, checkPolicyRateLimit } from "@/lib/security/rate-limit";

const MAX_CSV_BYTES = 2 * 1024 * 1024;

const importPayloadSchema = z.object({
  platform: z.enum(["GOOGLE", "META"]),
  sourceType: z.enum(["CSV_IMPORT", "SHEETS_IMPORT"]).optional().default("CSV_IMPORT"),
  csvText: z.string().min(1, "CSV content is required").max(MAX_CSV_BYTES, "CSV exceeds 2 MB limit"),
  defaultCurrency: z.string().min(3).max(5).optional().default("INR"),
  columnMap: z
    .object({
      date: z.string().optional(),
      campaignId: z.string().optional(),
      campaignName: z.string().optional(),
      spend: z.string().optional(),
      impressions: z.string().optional(),
      clicks: z.string().optional(),
      conversions: z.string().optional(),
      conversionValue: z.string().optional(),
      currency: z.string().optional(),
    })
    .optional(),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const session = await auth();

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const client = await prisma.client.findUnique({
    where: { id },
    select: { id: true, agencyId: true },
  });

  if (!client) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, isSuperAdmin: true, role: true },
  });

  if (!canPerformAction(user, "sync:trigger", client.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rate = checkPolicyRateLimit({
    scope: "agency",
    identifier: client.agencyId,
    endpoint: "import:csv",
    limit: 30,
    windowMs: 10 * 60 * 1000,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many import requests for this agency. Please wait before retrying." },
      { status: 429, headers: buildRateLimitHeaders(rate, 30) }
    );
  }

  try {
    const body = await request.json();
    const validated = importPayloadSchema.parse(body);

    const result = await MetricImportService.importCsvForClient({
      clientId: client.id,
      platform: validated.platform,
      sourceType: validated.sourceType,
      csvText: validated.csvText,
      defaultCurrency: validated.defaultCurrency,
      columnMap: validated.columnMap,
    });

    if (result.imported === 0 && result.errors.length > 0) {
      return NextResponse.json(
        { error: result.errors[0], details: result },
        { status: 400 }
      );
    }

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid import payload", details: error.flatten() },
        { status: 400 }
      );
    }
    console.error("Metric CSV import failed:", error);
    return NextResponse.json({ error: "Failed to import campaign metrics" }, { status: 500 });
  }
}
