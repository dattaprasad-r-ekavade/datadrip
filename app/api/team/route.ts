import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { canPerformAction } from "@/lib/auth/rbac";

const updateTeamRoleSchema = z.object({
  userId: z.string().min(1, "User ID is required"),
  role: z.enum(["ADMIN", "MEMBER"]),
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

  const users = await prisma.user.findMany({
    where: { agencyId: user.agencyId },
    select: { id: true, email: true, name: true, role: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({ users });
}

export async function PATCH(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const currentUser = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { agencyId: true, role: true, isSuperAdmin: true },
  });

  if (!currentUser?.agencyId && !currentUser?.isSuperAdmin) {
    return NextResponse.json({ error: "No agency found" }, { status: 400 });
  }

  if (!canPerformAction(currentUser, "team:manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let parsed: z.infer<typeof updateTeamRoleSchema>;
  try {
    parsed = updateTeamRoleSchema.parse(await request.json());
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Role must be ADMIN or MEMBER", details: error.flatten() },
        { status: 400 }
      );
    }
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: parsed.userId },
    select: { id: true, agencyId: true, isSuperAdmin: true },
  });

  if (!targetUser) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  if (!currentUser.isSuperAdmin && targetUser.agencyId !== currentUser.agencyId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (targetUser.isSuperAdmin) {
    return NextResponse.json({ error: "Cannot modify super admin role here" }, { status: 403 });
  }

  const updated = await prisma.user.update({
    where: { id: parsed.userId },
    data: { role: parsed.role },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      agencyId: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  return NextResponse.json(updated);
}
