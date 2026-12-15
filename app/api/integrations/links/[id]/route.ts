import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { ProviderAuthService } from "@/lib/services/provider-auth";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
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

  const deleted = await ProviderAuthService.disconnectClientLink(user.agencyId, id);
  if (!deleted) {
    return NextResponse.json({ error: "Account link not found" }, { status: 404 });
  }

  return NextResponse.json({ disconnected: true });
}
