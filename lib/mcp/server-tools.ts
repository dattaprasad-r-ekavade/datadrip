import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  type AuthContext,
  assertClientInAuthScope,
  buildScopedClientWhere,
} from "@/lib/auth/context";
import { QuotaService } from "@/lib/services/quotas";
import { JobQueueService } from "@/lib/services/jobs";
import { AuditLogService } from "@/lib/services/audit";
import { UsageService } from "@/lib/services/usage";
import { WORKFLOW_BUDGETS } from "@/lib/services/ai/router";

export const MCP_READ_TOOLS = [
  "list_clients",
  "get_sync_status",
  "get_campaign_metrics",
  "list_reports",
  "list_research_briefs",
  "list_keyword_clusters",
] as const;

export const MCP_DRAFT_TOOLS = [
  "run_campaign_assessment",
  "discover_keywords",
  "draft_ad_copy",
] as const;

export const ALL_MCP_TOOLS = [...MCP_READ_TOOLS, ...MCP_DRAFT_TOOLS] as const;

export type McpReadToolName = (typeof MCP_READ_TOOLS)[number];
export type McpDraftToolName = (typeof MCP_DRAFT_TOOLS)[number];
export type McpToolName = (typeof ALL_MCP_TOOLS)[number];

export const ALL_MCP_TOOL_NAMES: readonly string[] = ALL_MCP_TOOLS;

export class McpToolError extends Error {
  readonly httpStatus: number;
  readonly jsonRpcCode: number;
  readonly data?: unknown;

  constructor(options: {
    message: string;
    httpStatus: number;
    jsonRpcCode: number;
    data?: unknown;
  }) {
    super(options.message);
    this.name = "McpToolError";
    this.httpStatus = options.httpStatus;
    this.jsonRpcCode = options.jsonRpcCode;
    this.data = options.data;
  }
}

export interface McpToolDefinition {
  name: McpToolName;
  category: "read" | "draft";
  description: string;
  inputSchema: Record<string, unknown>;
}

const listClientsSchema = z.object({
  search: z.string().trim().max(120).optional(),
  limit: z.number().int().min(1).max(100).optional().default(50),
});

const getSyncStatusSchema = z.object({
  clientId: z.string().min(1),
});

const getCampaignMetricsSchema = z.object({
  clientId: z.string().min(1),
  platform: z.enum(["META", "GOOGLE"]).optional(),
  days: z.number().int().min(1).max(90).optional().default(30),
  limit: z.number().int().min(1).max(500).optional().default(200),
});

const listReportsSchema = z.object({
  clientId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional().default(20),
});

const listResearchBriefsSchema = z.object({
  clientId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional().default(20),
});

const listKeywordClustersSchema = z.object({
  clientId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional().default(20),
});

const runCampaignAssessmentSchema = z.object({
  clientId: z.string().min(1),
  days: z.number().int().min(1).max(90).optional().default(7),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
});

const discoverKeywordsSchema = z.object({
  clientId: z.string().min(1),
  seedKeywords: z.array(z.string().trim().min(1).max(80)).min(1).max(20),
  language: z.string().trim().min(1).max(40).optional().default("English"),
  geography: z.string().trim().min(1).max(80).optional().default("India"),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
});

const draftAdCopySchema = z.object({
  clientId: z.string().min(1),
  channel: z.enum(["GOOGLE", "META"]),
  brief: z.string().trim().min(5).max(2000),
  language: z.string().trim().max(40).optional(),
  targetKeywords: z.string().trim().max(500).optional(),
  offer: z.string().trim().max(200).optional(),
  targetAudience: z.string().trim().max(200).optional(),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
});

export const MCP_TOOL_DEFINITIONS: Record<McpToolName, McpToolDefinition> = {
  list_clients: {
    name: "list_clients",
    category: "read",
    description: "List clients accessible within the authorized agency and client scope.",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Optional client name search filter" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      },
      additionalProperties: false,
    },
  },
  get_sync_status: {
    name: "get_sync_status",
    category: "read",
    description: "Retrieve non-secret ad platform sync status for a scoped client.",
    inputSchema: {
      type: "object",
      required: ["clientId"],
      properties: {
        clientId: { type: "string", minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  get_campaign_metrics: {
    name: "get_campaign_metrics",
    category: "read",
    description: "Fetch campaign performance metrics for a scoped client.",
    inputSchema: {
      type: "object",
      required: ["clientId"],
      properties: {
        clientId: { type: "string", minLength: 1 },
        platform: { type: "string", enum: ["META", "GOOGLE"] },
        days: { type: "integer", minimum: 1, maximum: 90, default: 30 },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 200 },
      },
      additionalProperties: false,
    },
  },
  list_reports: {
    name: "list_reports",
    category: "read",
    description: "List generated performance reports for scoped clients.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
  },
  list_research_briefs: {
    name: "list_research_briefs",
    category: "read",
    description: "List sourced research briefs and citations for scoped clients.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
  },
  list_keyword_clusters: {
    name: "list_keyword_clusters",
    category: "read",
    description: "List keyword clusters and keyword ideas for scoped clients.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
  },
  run_campaign_assessment: {
    name: "run_campaign_assessment",
    category: "draft",
    description: "Enqueue an AI-grounded campaign assessment draft job for a scoped client.",
    inputSchema: {
      type: "object",
      required: ["clientId"],
      properties: {
        clientId: { type: "string", minLength: 1 },
        days: { type: "integer", minimum: 1, maximum: 90, default: 7 },
        idempotencyKey: { type: "string", minLength: 4, maxLength: 120 },
      },
      additionalProperties: false,
    },
  },
  discover_keywords: {
    name: "discover_keywords",
    category: "draft",
    description: "Enqueue a keyword discovery draft job for a scoped client.",
    inputSchema: {
      type: "object",
      required: ["clientId", "seedKeywords"],
      properties: {
        clientId: { type: "string", minLength: 1 },
        seedKeywords: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 80 },
          minItems: 1,
          maxItems: 20,
        },
        language: { type: "string", default: "English" },
        geography: { type: "string", default: "India" },
        idempotencyKey: { type: "string", minLength: 4, maxLength: 120 },
      },
      additionalProperties: false,
    },
  },
  draft_ad_copy: {
    name: "draft_ad_copy",
    category: "draft",
    description: "Enqueue an ad copywriting draft job for Google or Meta without publishing live.",
    inputSchema: {
      type: "object",
      required: ["clientId", "channel", "brief"],
      properties: {
        clientId: { type: "string", minLength: 1 },
        channel: { type: "string", enum: ["GOOGLE", "META"] },
        brief: { type: "string", minLength: 5, maxLength: 2000 },
        language: { type: "string", maxLength: 40 },
        targetKeywords: { type: "string", maxLength: 500 },
        offer: { type: "string", maxLength: 200 },
        targetAudience: { type: "string", maxLength: 200 },
        idempotencyKey: { type: "string", minLength: 4, maxLength: 120 },
      },
      additionalProperties: false,
    },
  },
};

export function isKnownMcpTool(name: string): name is McpToolName {
  return name in MCP_TOOL_DEFINITIONS;
}

export function getMcpToolDefinitions(allowedTools?: string[]): McpToolDefinition[] {
  const allowedSet = new Set(allowedTools ?? []);
  return ALL_MCP_TOOLS.filter((name) => allowedSet.has(name)).map(
    (name) => MCP_TOOL_DEFINITIONS[name]
  );
}

async function assertScopedClient(ctx: AuthContext, clientId: string) {
  try {
    return await assertClientInAuthScope(ctx, clientId);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Client access denied";
    const status = message === "Client not found" ? 404 : 403;
    throw new McpToolError({
      message,
      httpStatus: status,
      jsonRpcCode: status === 404 ? -32004 : -32003,
    });
  }
}

function buildScopedAgencyClientFilter(ctx: AuthContext, clientId?: string) {
  if (clientId) {
    return { agencyId: ctx.agencyId, clientId };
  }
  if (ctx.clientScope.mode === "ALL_IN_AGENCY") {
    return { agencyId: ctx.agencyId };
  }
  return {
    agencyId: ctx.agencyId,
    clientId: { in: ctx.clientScope.clientIds },
  };
}

function parseToolArgs<T extends z.ZodTypeAny>(schema: T, rawArgs: unknown): z.infer<T> {
  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    throw new McpToolError({
      message: "Invalid tool arguments",
      httpStatus: 400,
      jsonRpcCode: -32602,
      data: parsed.error.flatten(),
    });
  }
  return parsed.data;
}

async function reserveAndEnqueueDraftJob(input: {
  ctx: AuthContext;
  clientId: string;
  toolName: McpDraftToolName;
  workflowType: "assessment" | "keyword_discovery" | "copywriting";
  creditUnits: number;
  jobType: "AI_ASSESSMENT" | "KEYWORD_DISCOVERY" | "AD_COPYWRITING";
  idempotencyKey?: string;
  payload: Record<string, unknown>;
}) {
  const operationId = input.idempotencyKey
    ? `mcp:${input.ctx.agencyId}:${input.ctx.grantId ?? "user"}:${input.clientId}:${input.toolName}:${input.idempotencyKey}`
    : undefined;

  const quota = await QuotaService.reserveAiCredits({
    agencyId: input.ctx.agencyId,
    clientId: input.clientId,
    userId: input.ctx.userId,
    workflowType: input.workflowType,
    creditUnits: input.creditUnits,
    operationId,
  });

  if (!quota.allowed) {
    throw new McpToolError({
      message: quota.reason ?? "Monthly AI credit quota exceeded",
      httpStatus: 402,
      jsonRpcCode: -32002,
      data: { limit: quota.limit, used: quota.used, remaining: quota.remaining },
    });
  }

  try {
    const enqueued = await JobQueueService.enqueue({
      agencyId: input.ctx.agencyId,
      clientId: input.clientId,
      jobType: input.jobType,
      idempotencyKey: input.idempotencyKey,
      grantId: input.ctx.grantId ?? null,
      reservationId: quota.reservationId ?? null,
      payload: input.payload,
    });

    return {
      jobId: enqueued.job.id,
      status: enqueued.job.status,
      deduplicated: enqueued.deduplicated,
      reservationId: quota.reservationId ?? null,
    };
  } catch (err) {
    if (!quota.deduplicated) {
      await QuotaService.releaseReservation(quota.reservationId);
    }
    throw new McpToolError({
      message: err instanceof Error ? err.message : "Failed to enqueue draft job",
      httpStatus: 400,
      jsonRpcCode: -32602,
    });
  }
}

export async function executeMcpTool(
  ctx: AuthContext,
  toolName: string,
  rawArgs: unknown,
  meta?: { ipAddress?: string | null }
): Promise<unknown> {
  if (!ctx.allowedTools || !ctx.allowedTools.includes(toolName)) {
    throw new McpToolError({
      message: `Tool "${toolName}" is outside authorized scope`,
      httpStatus: 403,
      jsonRpcCode: -32003,
    });
  }

  if (!isKnownMcpTool(toolName)) {
    throw new McpToolError({
      message: `Unknown MCP tool: ${toolName}`,
      httpStatus: 404,
      jsonRpcCode: -32601,
    });
  }

  const startedAt = Date.now();
  let scopedClientId: string | null = null;
  let result: unknown;

  switch (toolName) {
    case "list_clients": {
      const args = parseToolArgs(listClientsSchema, rawArgs);
      const baseWhere = buildScopedClientWhere(ctx);
      const clients = await prisma.client.findMany({
        where: {
          ...baseWhere,
          ...(args.search ? { name: { contains: args.search } } : {}),
        },
        select: {
          id: true,
          agencyId: true,
          name: true,
          autoSendReports: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { name: "asc" },
        take: args.limit,
      });
      result = { clients };
      break;
    }

    case "get_sync_status": {
      const args = parseToolArgs(getSyncStatusSchema, rawArgs);
      const client = await assertScopedClient(ctx, args.clientId);
      scopedClientId = client.id;

      const [metaAccount, googleAccount, adAccountLinks] = await Promise.all([
        prisma.metaAccount.findUnique({
          where: { clientId: client.id },
          select: {
            id: true,
            accountId: true,
            timezone: true,
            lastSyncAt: true,
            lastSyncStatus: true,
            lastSyncError: true,
            updatedAt: true,
          },
        }),
        prisma.googleAccount.findUnique({
          where: { clientId: client.id },
          select: {
            id: true,
            customerId: true,
            timezone: true,
            lastSyncAt: true,
            lastSyncStatus: true,
            lastSyncError: true,
            updatedAt: true,
          },
        }),
        prisma.adAccountLink.findMany({
          where: { clientId: client.id, agencyId: ctx.agencyId },
          select: {
            id: true,
            provider: true,
            externalAccountId: true,
            accountName: true,
            currency: true,
            timezone: true,
            status: true,
            lastSyncAt: true,
            lastSyncStatus: true,
            lastSyncError: true,
          },
        }),
      ]);

      result = {
        clientId: client.id,
        clientName: client.name,
        metaAccount,
        googleAccount,
        adAccountLinks,
      };
      break;
    }

    case "get_campaign_metrics": {
      const args = parseToolArgs(getCampaignMetricsSchema, rawArgs);
      const client = await assertScopedClient(ctx, args.clientId);
      scopedClientId = client.id;

      const since = new Date(Date.now() - args.days * 86_400_000);
      const rows = await prisma.campaignMetric.findMany({
        where: {
          clientId: client.id,
          ...(args.platform ? { platform: args.platform } : {}),
          date: { gte: since },
        },
        select: {
          id: true,
          platform: true,
          campaignId: true,
          campaignName: true,
          date: true,
          spend: true,
          impressions: true,
          clicks: true,
          conversions: true,
          conversionValue: true,
          currency: true,
          roas: true,
          cpa: true,
          sourceType: true,
        },
        orderBy: { date: "desc" },
        take: args.limit,
      });

      const metrics = rows.map((r) => ({
        ...r,
        date: r.date.toISOString(),
        spend: Number(r.spend),
        conversions: Number(r.conversions),
        conversionValue: r.conversionValue !== null ? Number(r.conversionValue) : null,
        roas: r.roas !== null ? Number(r.roas) : null,
        cpa: r.cpa !== null ? Number(r.cpa) : null,
      }));

      const totals = metrics.reduce(
        (acc, m) => {
          acc.spend += m.spend;
          acc.impressions += m.impressions;
          acc.clicks += m.clicks;
          acc.conversions += m.conversions;
          return acc;
        },
        { spend: 0, impressions: 0, clicks: 0, conversions: 0 }
      );

      result = {
        clientId: client.id,
        clientName: client.name,
        days: args.days,
        totals,
        metrics,
      };
      break;
    }

    case "list_reports": {
      const args = parseToolArgs(listReportsSchema, rawArgs);
      if (args.clientId) {
        const client = await assertScopedClient(ctx, args.clientId);
        scopedClientId = client.id;
      }

      const reports = await prisma.report.findMany({
        where: {
          client: args.clientId
            ? { id: args.clientId, agencyId: ctx.agencyId }
            : buildScopedClientWhere(ctx),
        },
        select: {
          id: true,
          clientId: true,
          periodStart: true,
          periodEnd: true,
          periodKey: true,
          summary: true,
          status: true,
          approvedAt: true,
          sentAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: args.limit,
      });

      result = { reports };
      break;
    }

    case "list_research_briefs": {
      const args = parseToolArgs(listResearchBriefsSchema, rawArgs);
      if (args.clientId) {
        const client = await assertScopedClient(ctx, args.clientId);
        scopedClientId = client.id;
      }

      const briefs = await prisma.researchBrief.findMany({
        where: buildScopedAgencyClientFilter(ctx, args.clientId),
        select: {
          id: true,
          clientId: true,
          topic: true,
          summary: true,
          findings: true,
          hypotheses: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          sources: {
            select: {
              id: true,
              sourceUrl: true,
              sourceTitle: true,
              quotedSnippet: true,
              retrievedAt: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: args.limit,
      });

      result = { briefs };
      break;
    }

    case "list_keyword_clusters": {
      const args = parseToolArgs(listKeywordClustersSchema, rawArgs);
      if (args.clientId) {
        const client = await assertScopedClient(ctx, args.clientId);
        scopedClientId = client.id;
      }

      const clusters = await prisma.keywordCluster.findMany({
        where: buildScopedAgencyClientFilter(ctx, args.clientId),
        select: {
          id: true,
          clientId: true,
          name: true,
          intent: true,
          language: true,
          geography: true,
          createdAt: true,
          ideas: {
            select: {
              id: true,
              keyword: true,
              intent: true,
              matchTypeSuggestion: true,
              metricsSource: true,
              avgMonthlySearches: true,
              competitionIndex: true,
              lowTopOfPageBidMicros: true,
              highTopOfPageBidMicros: true,
              isNegativeCandidate: true,
              negativeReason: true,
              status: true,
            },
            orderBy: { avgMonthlySearches: "desc" },
            take: 50,
          },
        },
        orderBy: { createdAt: "desc" },
        take: args.limit,
      });

      result = {
        clusters: clusters.map((c) => ({
          ...c,
          ideas: c.ideas.map((idea) => ({
            ...idea,
            lowTopOfPageBidMicros:
              idea.lowTopOfPageBidMicros !== null ? Number(idea.lowTopOfPageBidMicros) : null,
            highTopOfPageBidMicros:
              idea.highTopOfPageBidMicros !== null ? Number(idea.highTopOfPageBidMicros) : null,
          })),
        })),
      };
      break;
    }

    case "run_campaign_assessment": {
      const args = parseToolArgs(runCampaignAssessmentSchema, rawArgs);
      const client = await assertScopedClient(ctx, args.clientId);
      scopedClientId = client.id;

      result = await reserveAndEnqueueDraftJob({
        ctx,
        clientId: client.id,
        toolName: "run_campaign_assessment",
        workflowType: "assessment",
        creditUnits: WORKFLOW_BUDGETS.assessment.creditUnits,
        jobType: "AI_ASSESSMENT",
        idempotencyKey: args.idempotencyKey,
        payload: {
          clientId: client.id,
          days: args.days,
          userId: ctx.userId,
        },
      });
      break;
    }

    case "discover_keywords": {
      const args = parseToolArgs(discoverKeywordsSchema, rawArgs);
      const client = await assertScopedClient(ctx, args.clientId);
      scopedClientId = client.id;

      result = await reserveAndEnqueueDraftJob({
        ctx,
        clientId: client.id,
        toolName: "discover_keywords",
        workflowType: "keyword_discovery",
        creditUnits: WORKFLOW_BUDGETS.keyword_discovery.creditUnits,
        jobType: "KEYWORD_DISCOVERY",
        idempotencyKey: args.idempotencyKey,
        payload: {
          clientId: client.id,
          seedKeywords: args.seedKeywords,
          language: args.language,
          geography: args.geography,
          userId: ctx.userId,
        },
      });
      break;
    }

    case "draft_ad_copy": {
      const args = parseToolArgs(draftAdCopySchema, rawArgs);
      const client = await assertScopedClient(ctx, args.clientId);
      scopedClientId = client.id;

      result = await reserveAndEnqueueDraftJob({
        ctx,
        clientId: client.id,
        toolName: "draft_ad_copy",
        workflowType: "copywriting",
        creditUnits: WORKFLOW_BUDGETS.copywriting.creditUnits,
        jobType: "AD_COPYWRITING",
        idempotencyKey: args.idempotencyKey,
        payload: {
          clientId: client.id,
          channel: args.channel,
          brief: args.brief,
          language: args.language,
          targetKeywords: args.targetKeywords,
          offer: args.offer,
          targetAudience: args.targetAudience,
          userId: ctx.userId,
        },
      });
      break;
    }
  }

  const durationMs = Math.max(0, Date.now() - startedAt);
  await Promise.all([
    AuditLogService.record({
      agencyId: ctx.agencyId,
      userId: ctx.userId,
      action: "mcp.tool.call",
      entityType: "McpTool",
      entityId: toolName,
      metadata: {
        toolName,
        grantId: ctx.grantId ?? null,
        clientId: scopedClientId,
        durationMs,
      },
      ipAddress: meta?.ipAddress ?? null,
    }),
    UsageService.recordEvent({
      agencyId: ctx.agencyId,
      clientId: scopedClientId,
      userId: ctx.userId,
      workflowType: "mcp_tool",
      creditUnits: 0,
      estimatedCostInr: 0,
      durationMs,
    }),
  ]);

  return result;
}
