import { prisma } from "@/lib/prisma";

export class AuditLogService {
  static async record(input: {
    agencyId?: string | null;
    userId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
    ipAddress?: string | null;
  }) {
    return prisma.auditLog.create({
      data: {
        agencyId: input.agencyId ?? null,
        userId: input.userId ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        metadata: (input.metadata ?? {}) as object,
        ipAddress: input.ipAddress ?? null,
      },
    });
  }

  static async listForAgency(agencyId: string, take = 50) {
    return prisma.auditLog.findMany({
      where: { agencyId },
      orderBy: { createdAt: "desc" },
      take,
    });
  }
}
