import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AuditLogService } from "@/lib/services/audit";
import {
  ExternalEvidenceService,
  type ExternalEvidenceItem,
} from "@/lib/services/evidence";
import type { McpTransportOptions } from "@/lib/mcp/client";

export interface GoogleRsaVariant {
  headlines: string[];
  descriptions: string[];
}

export interface MetaAdVariant {
  primaryText: string;
  headline: string;
  description: string;
  cta: string;
}

export interface CopyValidationResult {
  valid: boolean;
  warnings: string[];
}

const DEFAULT_PROHIBITED_PHRASES = [
  "100% guaranteed",
  "guaranteed results",
  "guaranteed roi",
  "get rich quick",
  "miracle cure",
];

const clampText = (text: string, maxLen: number): string => {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen).trim();
  const lastSpace = cut.lastIndexOf(" ");
  return lastSpace > maxLen * 0.5 ? cut.slice(0, lastSpace) : cut;
};

export function validateGoogleRsaVariant(
  variant: GoogleRsaVariant,
  extraProhibitedTerms?: string[]
): CopyValidationResult {
  const warnings: string[] = [];

  if (variant.headlines.length === 0 || variant.headlines.length > 15) {
    warnings.push(`Google RSA requires 1–15 headlines (got ${variant.headlines.length}).`);
  }
  if (variant.descriptions.length === 0 || variant.descriptions.length > 4) {
    warnings.push(`Google RSA requires 1–4 descriptions (got ${variant.descriptions.length}).`);
  }

  variant.headlines.forEach((h, i) => {
    if (h.length > 30) {
      warnings.push(`Headline ${i + 1} exceeds 30 chars (${h.length}): "${h}"`);
    }
  });

  variant.descriptions.forEach((d, i) => {
    if (d.length > 90) {
      warnings.push(`Description ${i + 1} exceeds 90 chars (${d.length}): "${d}"`);
    }
  });

  const combined = [...variant.headlines, ...variant.descriptions].join(" ").toLowerCase();
  const prohibited = [
    ...DEFAULT_PROHIBITED_PHRASES,
    ...(extraProhibitedTerms ?? []).map((t) => t.toLowerCase()),
  ].filter(Boolean);

  for (const term of prohibited) {
    if (combined.includes(term)) {
      warnings.push(`Contains prohibited claim/term: "${term}"`);
    }
  }

  return { valid: warnings.length === 0, warnings };
}

export function validateMetaAdVariants(
  variants: MetaAdVariant[],
  extraProhibitedTerms?: string[]
): CopyValidationResult {
  const warnings: string[] = [];
  const prohibited = [
    ...DEFAULT_PROHIBITED_PHRASES,
    ...(extraProhibitedTerms ?? []).map((t) => t.toLowerCase()),
  ].filter(Boolean);

  if (variants.length === 0) {
    warnings.push("At least one Meta ad variant is required.");
  }

  variants.forEach((v, i) => {
    if (v.headline.length > 40) {
      warnings.push(`Variant ${i + 1} headline exceeds 40 chars (${v.headline.length}).`);
    }
    if (v.description.length > 30) {
      warnings.push(`Variant ${i + 1} description exceeds 30 chars (${v.description.length}).`);
    }
    if (v.primaryText.length > 500) {
      warnings.push(`Variant ${i + 1} primary text exceeds 500 chars (${v.primaryText.length}).`);
    }
    const text = `${v.primaryText} ${v.headline} ${v.description}`.toLowerCase();
    for (const term of prohibited) {
      if (text.includes(term)) {
        warnings.push(`Variant ${i + 1} contains prohibited claim/term: "${term}"`);
      }
    }
  });

  return { valid: warnings.length === 0, warnings };
}

export function generateStructuredVariants(input: {
  channel: Platform;
  offer: string;
  targetAudience: string;
  brief: string;
  targetKeywords?: string;
  language?: string;
}): GoogleRsaVariant | MetaAdVariant[] {
  const keywords = (input.targetKeywords ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  const leadKeyword = keywords[0] || input.offer;

  if (input.channel === "GOOGLE") {
    const rawHeadlines = [
      clampText(leadKeyword, 30),
      clampText(input.offer, 30),
      clampText(`Built For ${input.targetAudience}`, 30),
      clampText("Book Your Free Demo Today", 30),
      clampText("Transparent Pricing In INR", 30),
      clampText("Get Started In Minutes", 30),
      ...(keywords.slice(1, 5).map((k) => clampText(k, 30))),
    ];
    const uniqueHeadlines = Array.from(new Set(rawHeadlines.filter(Boolean))).slice(0, 15);

    const descriptions = [
      clampText(`${input.offer} tailored for ${input.targetAudience}. ${input.brief}`, 90),
      clampText(`Compare options and request a tailored quote for ${input.offer} today.`, 90),
      clampText(`Designed for ${input.targetAudience}. Clear deliverables and fast onboarding.`, 90),
    ];

    return { headlines: uniqueHeadlines, descriptions };
  }

  return [
    {
      primaryText: clampText(
        `Looking for ${input.offer}? Built for ${input.targetAudience} — ${input.brief}`,
        220
      ),
      headline: clampText(input.offer, 40),
      description: clampText("Request details today", 30),
      cta: "Learn More",
    },
    {
      primaryText: clampText(
        `${input.targetAudience}: simplify results with ${input.offer}. See how it works before committing.`,
        220
      ),
      headline: clampText(`Start ${leadKeyword}`, 40),
      description: clampText("Book a quick walkthrough", 30),
      cta: "Get Quote",
    },
  ];
}

export function exportAdCopyDraftCsv(draft: {
  channel: string;
  variants: unknown;
}): string {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;

  if (draft.channel === "GOOGLE") {
    const v = draft.variants as GoogleRsaVariant;
    const rows = [
      ["Type", "Index", "Text", "CharCount"].join(","),
      ...(v.headlines ?? []).map((h, i) => ["Headline", i + 1, esc(h), h.length].join(",")),
      ...(v.descriptions ?? []).map((d, i) => ["Description", i + 1, esc(d), d.length].join(",")),
    ];
    return rows.join("\n");
  }

  const list = (Array.isArray(draft.variants) ? draft.variants : []) as MetaAdVariant[];
  const rows = [
    ["Variant", "PrimaryText", "Headline", "Description", "CTA"].join(","),
    ...list.map((item, i) =>
      [i + 1, esc(item.primaryText), esc(item.headline), esc(item.description), esc(item.cta)].join(",")
    ),
  ];
  return rows.join("\n");
}

export class CopywritingService {
  static async upsertBrandVoice(input: {
    agencyId: string;
    clientId: string;
    offer: string;
    targetAudience: string;
    tone?: string;
    landingPageUrl?: string;
    prohibitedTerms?: string;
    approvedClaims?: string;
  }) {
    return prisma.brandVoiceProfile.upsert({
      where: { clientId: input.clientId },
      update: {
        offer: input.offer,
        targetAudience: input.targetAudience,
        tone: input.tone ?? "Professional & Direct",
        landingPageUrl: input.landingPageUrl ?? null,
        prohibitedTerms: input.prohibitedTerms ?? null,
        approvedClaims: input.approvedClaims ?? null,
      },
      create: {
        agencyId: input.agencyId,
        clientId: input.clientId,
        offer: input.offer,
        targetAudience: input.targetAudience,
        tone: input.tone ?? "Professional & Direct",
        landingPageUrl: input.landingPageUrl ?? null,
        prohibitedTerms: input.prohibitedTerms ?? null,
        approvedClaims: input.approvedClaims ?? null,
      },
    });
  }

  static async createDraft(input: {
    agencyId: string;
    clientId: string;
    channel: Platform;
    brief: string;
    language?: string;
    targetKeywords?: string;
    offer?: string;
    targetAudience?: string;
    customVariants?: GoogleRsaVariant | MetaAdVariant[];
    includeExternalEvidence?: boolean;
    transportOptions?: McpTransportOptions;
  }) {
    const client = await prisma.client.findFirst({
      where: { id: input.clientId, agencyId: input.agencyId },
      select: { id: true },
    });
    if (!client) {
      throw new Error("Client does not belong to authorized agency");
    }

    const profile = await prisma.brandVoiceProfile.findFirst({
      where: { clientId: input.clientId, agencyId: input.agencyId },
    });

    let externalEvidence: ExternalEvidenceItem[] = [];
    if (input.includeExternalEvidence) {
      const collected = await ExternalEvidenceService.collectClientEvidence({
        agencyId: input.agencyId,
        clientId: input.clientId,
        workflow: "copywriting",
        query: input.brief.slice(0, 120),
        transportOptions: input.transportOptions,
      });
      externalEvidence = collected.items;
    }

    const offer = input.offer || profile?.offer || "Performance Campaign";
    const targetAudience = input.targetAudience || profile?.targetAudience || "Target Customers";
    const extraProhibited = (profile?.prohibitedTerms ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const enrichedBrief =
      externalEvidence.length > 0
        ? `${input.brief}\n[Attributed External Context (${externalEvidence
            .map((e) => e.sourceUri)
            .join(", ")}): ${externalEvidence.map((e) => e.snippet.slice(0, 140)).join(" | ")}]`
        : input.brief;

    const variants =
      input.customVariants ??
      generateStructuredVariants({
        channel: input.channel,
        offer,
        targetAudience,
        brief: enrichedBrief,
        targetKeywords: input.targetKeywords,
        language: input.language,
      });

    const validation =
      input.channel === "GOOGLE"
        ? validateGoogleRsaVariant(variants as GoogleRsaVariant, extraProhibited)
        : validateMetaAdVariants(variants as MetaAdVariant[], extraProhibited);

    const draft = await prisma.adCopyDraft.create({
      data: {
        agencyId: input.agencyId,
        clientId: input.clientId,
        brandVoiceId: profile?.id ?? null,
        channel: input.channel,
        language: input.language ?? "English",
        brief: input.brief,
        targetKeywords: input.targetKeywords ?? null,
        variants: variants as object,
        validationWarnings: validation.warnings,
        status: "DRAFT",
      },
    });

    return { draft, validation };
  }

  static async updateDraftStatus(input: {
    draftId: string;
    agencyId: string;
    userId: string;
    status: "REVIEWED" | "APPROVED" | "EXPORTED";
  }) {
    const existing = await prisma.adCopyDraft.findFirst({
      where: { id: input.draftId, agencyId: input.agencyId },
    });
    if (!existing) {
      return null;
    }

    const updated = await prisma.adCopyDraft.update({
      where: { id: existing.id },
      data: {
        status: input.status,
        reviewedById: input.userId,
        ...(input.status === "APPROVED" ? { approvedAt: new Date() } : {}),
        ...(input.status === "EXPORTED" ? { exportedAt: new Date() } : {}),
      },
    });

    await AuditLogService.record({
      agencyId: input.agencyId,
      userId: input.userId,
      action: `copywriting.${input.status.toLowerCase()}`,
      entityType: "AdCopyDraft",
      entityId: updated.id,
    });

    return updated;
  }
}
