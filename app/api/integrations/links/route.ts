import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";
import { ProviderAuthService } from "@/lib/services/provider-auth";
import { ProviderApiError } from "@/lib/integrations/errors";

const linkSchema = z.object({
  clientId: z.string().min(1),
  authorizationId: z.string().min(1),
  externalAccountId: z.string().min(1),
  loginCustomerId: z.string().nullable().optional(),
});

export async function POST(request: NextRequest) {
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
    const body = linkSchema.parse(await request.json());
    const link = await ProviderAuthService.linkAdAccountToClient({
      agencyId: user.agencyId,
      clientId: body.clientId,
      authorizationId: body.authorizationId,
      externalAccountId: body.externalAccountId,
      loginCustomerId: body.loginCustomerId,
    });
    return NextResponse.json({ link }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid link payload" }, { status: 400 });
    }
    if (error instanceof ProviderApiError) {
      return NextResponse.json({ error: error.message, kind: error.kind }, { status: error.status });
    }
    return NextResponse.json({ error: "Failed to link ad account" }, { status: 500 });
  }
}
