import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { ProviderAuthService } from "@/lib/services/provider-auth";
import { ProviderApiError } from "@/lib/integrations/errors";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!user?.agencyId || !canPerformAction(user, "integration:connect", user.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const accounts = await ProviderAuthService.listDiscoverableAccounts(user.agencyId, id);
    return NextResponse.json({ accounts });
  } catch (error) {
    if (error instanceof ProviderApiError) {
      return NextResponse.json({ error: error.message, kind: error.kind }, { status: error.status });
    }
    return NextResponse.json({ error: "Failed to list accessible accounts" }, { status: 500 });
  }
}
