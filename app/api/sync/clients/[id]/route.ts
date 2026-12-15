import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { SyncService, type SyncOptions } from "@/lib/services/sync";
import { canPerformAction } from "@/lib/auth/rbac";
import { buildRateLimitHeaders, checkPolicyRateLimit } from "@/lib/security/rate-limit";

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
    select: { agencyId: true },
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
    endpoint: "sync:client",
    limit: 20,
    windowMs: 10 * 60 * 1000,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many sync requests for this agency. Please wait before retrying." },
      { status: 429, headers: buildRateLimitHeaders(rate, 20) }
    );
  }

  let syncOptions: SyncOptions | undefined;
  try {
    const raw = await request.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as SyncOptions;
      syncOptions = {
        days:
          typeof parsed.days === "number" && Number.isFinite(parsed.days)
            ? Math.min(90, Math.max(1, Math.floor(parsed.days)))
            : undefined,
        since: typeof parsed.since === "string" ? parsed.since : undefined,
        until: typeof parsed.until === "string" ? parsed.until : undefined,
        includeToday: Boolean(parsed.includeToday),
      };
    }
  } catch {
    return NextResponse.json({ error: "Invalid sync options JSON" }, { status: 400 });
  }

  try {
    const summary = await SyncService.syncClient(id, syncOptions);
    const hasFailure = !summary.meta.success || !summary.google.success;
    return NextResponse.json(summary, { status: hasFailure ? 207 : 200 });
  } catch (error) {
    console.error("Sync failed:", error);
    return NextResponse.json({ error: "Sync failed" }, { status: 500 });
  }
}
