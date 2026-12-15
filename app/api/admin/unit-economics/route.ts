import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdminSession } from "@/lib/auth/session";
import { UsageService } from "@/lib/services/usage";

export async function GET(request: NextRequest) {
  try {
    await requireSuperAdminSession();
  } catch {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const rawDays = Number(searchParams.get("days") ?? "30");
  const days = Number.isFinite(rawDays) ? Math.min(90, Math.max(1, Math.floor(rawDays))) : 30;

  const summary = await UsageService.getAdminUnitEconomics(days);
  return NextResponse.json(summary);
}
