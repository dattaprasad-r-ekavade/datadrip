import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { BillingService, isSelfServiceBillingEnabled } from "@/lib/services/billing";
import { PricingService } from "@/lib/services/pricing";

const checkoutSchema = z.object({
  planTier: z.enum(["STARTER", "GROWTH", "SCALE", "ENTERPRISE"]),
});

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!isSelfServiceBillingEnabled()) {
    return NextResponse.json(
      { error: "Self-service checkout is disabled during manual pilots. Contact support to change plans." },
      { status: 503 }
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!user?.agencyId || !canPerformAction(user, "agency:update_settings", user.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const body = checkoutSchema.parse(await request.json());
    const plan = await PricingService.getPlanForAgency({ plan: body.planTier });
    if (
      !plan ||
      plan.id === "default-fail-closed" ||
      !plan.isActive ||
      plan.tier !== body.planTier ||
      Number(plan.priceMonthly) <= 0
    ) {
      return NextResponse.json(
        { error: "Selected plan is not active or configured for self-service checkout" },
        { status: 400 }
      );
    }

    const order = await BillingService.createCheckoutOrder({
      agencyId: user.agencyId,
      planTier: body.planTier,
      baseAmountInr: Number(plan.priceMonthly),
    });

    return NextResponse.json(order, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid plan selection" }, { status: 400 });
    }
    console.error("Billing checkout failed:", error);
    return NextResponse.json({ error: "Failed to initiate checkout" }, { status: 500 });
  }
}
