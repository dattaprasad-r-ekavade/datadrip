import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { PricingService } from "@/lib/services/pricing";
import { QuotaService } from "@/lib/services/quotas";
import { isSelfServiceBillingEnabled } from "@/lib/services/billing";
import BillingClientPage from "./client-page";

export default async function BillingPage() {
  const session = await requireSession();
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, isSuperAdmin: true },
  });

  const activePlans = await PricingService.listActive();

  let agencyData: {
    id: string;
    name: string;
    plan: string;
    billingStatus: string;
    clientCount: number;
    userCount: number;
    monthlyCreditsUsed: number;
  } | null = null;

  let activePlanLimits: {
    name: string;
    priceMonthly: number;
    clientLimit: number | null;
    userLimit: number | null;
    aiCredits: number | null;
  } | null = null;

  let invoices: Array<{
    id: string;
    invoiceNumber: string;
    planTier: string;
    amountInr: number;
    gstAmountInr: number;
    totalInr: number;
    status: string;
    issuedAt: string;
  }> = [];

  if (user?.agencyId) {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const [agency, insightCount, usageAgg, dbInvoices] = await Promise.all([
      prisma.agency.findUnique({
        where: { id: user.agencyId },
        select: {
          id: true,
          name: true,
          plan: true,
          billingStatus: true,
          _count: { select: { clients: true, users: true } },
        },
      }),
      prisma.insight.count({
        where: { client: { agencyId: user.agencyId }, createdAt: { gte: startOfMonth } },
      }),
      prisma.usageEvent.aggregate({
        where: { agencyId: user.agencyId, createdAt: { gte: startOfMonth } },
        _sum: { creditUnits: true },
      }),
      prisma.billingInvoice.findMany({
        where: { agencyId: user.agencyId },
        orderBy: { issuedAt: "desc" },
        take: 24,
      }),
    ]);

    if (agency) {
      const creditUnits = Number(usageAgg._sum.creditUnits ?? 0);
      agencyData = {
        id: agency.id,
        name: agency.name,
        plan: agency.plan,
        billingStatus: agency.billingStatus,
        clientCount: agency._count.clients,
        userCount: agency._count.users,
        monthlyCreditsUsed: Math.max(creditUnits, insightCount),
      };

      const [matchedPlan, effectiveLimits] = await Promise.all([
        PricingService.getPlanForAgency(agency),
        QuotaService.getEffectiveLimits(agency.id),
      ]);
      activePlanLimits = {
        name: agency.billingStatus === "FREE_PILOT" ? "Free Pilot" : (matchedPlan?.name ?? agency.plan),
        priceMonthly:
          agency.billingStatus === "FREE_PILOT" ? 0 : Number(matchedPlan?.priceMonthly ?? 0),
        clientLimit: effectiveLimits.clientLimit,
        userLimit: effectiveLimits.userLimit,
        aiCredits: effectiveLimits.aiCredits,
      };

      invoices = dbInvoices.map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        planTier: inv.planTier,
        amountInr: Number(inv.amountInr),
        gstAmountInr: Number(inv.gstAmountInr),
        totalInr: Number(inv.totalInr),
        status: inv.status,
        issuedAt: inv.issuedAt.toISOString(),
      }));
    }
  }

  return (
    <BillingClientPage
      isSuperAdmin={Boolean(user?.isSuperAdmin)}
      selfServiceEnabled={isSelfServiceBillingEnabled()}
      agency={agencyData}
      activePlanLimits={activePlanLimits}
      plans={activePlans.map((p) => ({
        id: p.id,
        tier: p.tier,
        name: p.name,
        description: p.description,
        priceMonthly: Number(p.priceMonthly),
        features: Array.isArray(p.features) ? p.features.map(String) : [],
      }))}
      invoices={invoices}
    />
  );
}
