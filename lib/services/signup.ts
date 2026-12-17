import { hash } from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { AuditLogService } from "@/lib/services/audit";

export const FREE_PILOT_QUOTA_DEFAULTS = {
  clientLimit: 10,
  userLimit: 3,
  aiCredits: 100,
  reportLimit: 30,
  syncLimit: 200,
} as const;

export const signupInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Full name must be at least 2 characters")
    .max(100, "Full name is too long"),
  agencyName: z
    .string()
    .trim()
    .min(2, "Agency name must be at least 2 characters")
    .max(120, "Agency name is too long"),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Enter a valid email address")
    .max(254, "Email address is too long"),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password is too long"),
  timezone: z.string().trim().min(1).max(64).optional().default("Asia/Kolkata"),
});

export type SignupInput = z.input<typeof signupInputSchema>;

export class SignupError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "SignupError";
    this.status = status;
  }
}

export function isPublicSignupEnabled(): boolean {
  return (process.env.ALLOW_PUBLIC_SIGNUP ?? "true").trim().toLowerCase() !== "false";
}

export interface SignupResult {
  user: {
    id: string;
    email: string;
    name: string | null;
    role: string;
    agencyId: string;
  };
  agency: {
    id: string;
    name: string;
    plan: string;
    billingStatus: string;
    timezone: string;
  };
}

export async function registerFreePilotAgency(rawInput: unknown): Promise<SignupResult> {
  if (!isPublicSignupEnabled()) {
    throw new SignupError("Public signups are currently closed. Please request a pilot invite.", 403);
  }

  const parsed = signupInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new SignupError(firstIssue?.message ?? "Invalid signup details", 400);
  }

  const { name, agencyName, email, password, timezone } = parsed.data;
  const hashedPassword = await hash(password, 12);

  let created: SignupResult;
  try {
    created = await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({
        where: { email },
        select: { id: true },
      });

      if (existing) {
        throw new SignupError(
          "An account with this email already exists. Please sign in instead.",
          409
        );
      }

      const agency = await tx.agency.create({
        data: {
          name: agencyName,
          timezone,
          plan: "STARTER",
          aiEnabled: true,
          billingStatus: "FREE_PILOT",
        },
        select: {
          id: true,
          name: true,
          plan: true,
          billingStatus: true,
          timezone: true,
        },
      });

      await tx.quotaOverride.create({
        data: {
          agencyId: agency.id,
          clientLimit: FREE_PILOT_QUOTA_DEFAULTS.clientLimit,
          userLimit: FREE_PILOT_QUOTA_DEFAULTS.userLimit,
          aiCredits: FREE_PILOT_QUOTA_DEFAULTS.aiCredits,
          reportLimit: FREE_PILOT_QUOTA_DEFAULTS.reportLimit,
          syncLimit: FREE_PILOT_QUOTA_DEFAULTS.syncLimit,
          reason: "Self-serve free pilot access (no payment required)",
        },
      });

      const user = await tx.user.create({
        data: {
          email,
          name,
          hashedPassword,
          role: "ADMIN",
          isSuperAdmin: false,
          agencyId: agency.id,
        },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          agencyId: true,
        },
      });

      return {
        user: {
          ...user,
          agencyId: agency.id,
        },
        agency,
      };
    });
  } catch (error) {
    if (error instanceof SignupError) {
      throw error;
    }
    const code = (error as { code?: string })?.code;
    if (code === "P2002") {
      throw new SignupError(
        "An account with this email already exists. Please sign in instead.",
        409
      );
    }
    throw error;
  }

  try {
    await AuditLogService.record({
      action: "agency.free_pilot_signup",
      agencyId: created.agency.id,
      userId: created.user.id,
      entityType: "Agency",
      entityId: created.agency.id,
      metadata: {
        billingStatus: created.agency.billingStatus,
        plan: created.agency.plan,
      },
    });
  } catch {
    // Non-fatal: signup already committed
  }

  return created;
}
