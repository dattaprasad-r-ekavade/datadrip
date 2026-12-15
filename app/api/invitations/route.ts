import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { InvitationService } from "@/lib/services/invitations";
import { QuotaService } from "@/lib/services/quotas";
import { sendEmail } from "@/lib/services/email";
import { canPerformAction } from "@/lib/auth/rbac";

const inviteSchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(["ADMIN", "MEMBER"]).default("MEMBER"),
});

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true },
  });

  if (!user?.agencyId) {
    return NextResponse.json({ error: "No agency found" }, { status: 400 });
  }

  const invitations = await InvitationService.listByAgency(user.agencyId);
  return NextResponse.json({ invitations });
}

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, isSuperAdmin: true, role: true },
  });

  if (!user?.agencyId) {
    return NextResponse.json({ error: "No agency found" }, { status: 400 });
  }

  if (!canPerformAction(user, "invitation:create", user.agencyId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const agency = await prisma.agency.findUnique({
    where: { id: user.agencyId },
    select: { id: true },
  });

  if (!agency) {
    return NextResponse.json({ error: "Agency not found" }, { status: 404 });
  }

  const quota = await QuotaService.checkUserQuota(agency.id);
  if (!quota.allowed) {
    return NextResponse.json(
      { error: quota.reason ?? "User limit reached for current plan" },
      { status: quota.status, headers: quota.headers }
    );
  }

  try {
    const body = inviteSchema.parse(await request.json());

    const invitation = await InvitationService.create({
      email: body.email,
      role: body.role,
      agencyId: agency.id,
      invitedById: session.user.id,
    });

    const baseUrl = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
    const inviteUrl = `${baseUrl}/invite/${invitation.token}`;

    await sendEmail({
      to: invitation.email,
      subject: "You're invited to SuperAdverts",
      html: `<p>You have been invited to SuperAdverts. <a href="${inviteUrl}">Accept invitation</a>.</p>`,
    });

    const safeInvitation = {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      agencyId: invitation.agencyId,
      invitedById: invitation.invitedById,
      expiresAt: invitation.expiresAt,
      acceptedAt: invitation.acceptedAt,
      createdAt: invitation.createdAt,
    };

    return NextResponse.json(safeInvitation, { status: 201, headers: quota.headers });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid invitation payload" }, { status: 400 });
    }
    console.error("Failed to create invitation:", error);
    return NextResponse.json({ error: "Failed to invite user" }, { status: 400 });
  }
}
