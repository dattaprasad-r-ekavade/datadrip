import { randomBytes, timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { signState } from "@/lib/security/encryption";

export const OAUTH_BINDING_COOKIE = "sa_oauth_bind";
const OAUTH_ATTEMPT_TTL_MS = 10 * 60 * 1000;

export const getOAuthBindingCookieName = (nonce: string): string =>
  `${OAUTH_BINDING_COOKIE}_${nonce.slice(0, 12)}`;

export const extractNonceFromOAuthState = (stateParam: string | null | undefined): string | null => {
  if (!stateParam) return null;
  const payload = verifyOAuthState(stateParam);
  return payload?.nonce ?? null;
};

export type OAuthProviderName = "meta" | "google-ads";

export interface OAuthStatePayload {
  provider: OAuthProviderName;
  clientId: string;
  userId: string;
  nonce?: string;
  returnTo?: string;
  exp: number;
}

export const sanitizeReturnTo = (
  value: string | null | undefined,
  fallback = "/dashboard/clients"
): string => {
  if (!value) {
    return fallback;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return fallback;
  }
  if (/[\r\n]/.test(trimmed)) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, "http://localhost");
    if (parsed.origin !== "http://localhost") {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
};

const encode = (payload: OAuthStatePayload) => {
  const json = JSON.stringify(payload);
  return Buffer.from(json, "utf8").toString("base64url");
};

const decode = (value: string): OAuthStatePayload | null => {
  try {
    const json = Buffer.from(value, "base64url").toString("utf8");
    return JSON.parse(json) as OAuthStatePayload;
  } catch {
    return null;
  }
};

export const createOAuthState = (payload: OAuthStatePayload) => {
  const encoded = encode(payload);
  const signature = signState(encoded);
  return `${encoded}.${signature}`;
};

export const verifyOAuthState = (value: string): OAuthStatePayload | null => {
  const parts = value.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [encoded, signature] = parts;
  if (!encoded || !signature) {
    return null;
  }

  const expectedSignature = signState(encoded);
  const sigBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expectedSignature, "utf8");
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  const payload = decode(encoded);
  if (!payload || typeof payload.exp !== "number" || Date.now() > payload.exp) {
    return null;
  }

  return payload;
};

export async function createOAuthAttempt(input: {
  provider: OAuthProviderName;
  agencyId: string;
  clientId: string;
  initiatingUserId: string;
  returnTo?: string | null;
}) {
  const nonce = randomBytes(24).toString("hex");
  const sessionBinding = randomBytes(24).toString("hex");
  const safeReturnTo = sanitizeReturnTo(input.returnTo);
  const expiresAt = new Date(Date.now() + OAUTH_ATTEMPT_TTL_MS);

  await prisma.oAuthAttempt.create({
    data: {
      nonce,
      agencyId: input.agencyId,
      clientId: input.clientId,
      initiatingUserId: input.initiatingUserId,
      provider: input.provider,
      sessionBinding,
      returnTo: safeReturnTo,
      expiresAt,
    },
  });

  const state = createOAuthState({
    provider: input.provider,
    clientId: input.clientId,
    userId: input.initiatingUserId,
    nonce,
    returnTo: safeReturnTo,
    exp: expiresAt.getTime(),
  });

  return {
    state,
    nonce,
    sessionBinding,
    returnTo: safeReturnTo,
    expiresAt,
  };
}

export type ConsumeOAuthAttemptResult =
  | {
      ok: true;
      attempt: {
        nonce: string;
        agencyId: string;
        clientId: string;
        initiatingUserId: string;
        provider: string;
        returnTo: string;
      };
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 409;
      error: string;
      returnTo: string;
    };

export async function consumeOAuthAttempt(input: {
  stateParam: string;
  provider: OAuthProviderName;
  currentUserId: string;
  sessionBinding: string | null | undefined;
}): Promise<ConsumeOAuthAttemptResult> {
  const payload = verifyOAuthState(input.stateParam);
  const fallbackReturnTo = sanitizeReturnTo(payload?.returnTo);

  if (!payload || payload.provider !== input.provider || !payload.nonce) {
    return {
      ok: false,
      status: 400,
      error: "Invalid or expired OAuth state",
      returnTo: fallbackReturnTo,
    };
  }

  if (payload.userId !== input.currentUserId) {
    return {
      ok: false,
      status: 403,
      error: "OAuth callback session does not match initiating user",
      returnTo: fallbackReturnTo,
    };
  }

  if (!input.sessionBinding) {
    return {
      ok: false,
      status: 403,
      error: "Missing OAuth session binding cookie",
      returnTo: fallbackReturnTo,
    };
  }

  const now = new Date();
  const consumed = await prisma.oAuthAttempt.updateMany({
    where: {
      nonce: payload.nonce,
      provider: input.provider,
      initiatingUserId: input.currentUserId,
      sessionBinding: input.sessionBinding,
      consumedAt: null,
      expiresAt: { gt: now },
    },
    data: {
      consumedAt: now,
    },
  });

  if (consumed.count === 0) {
    const existing = await prisma.oAuthAttempt.findUnique({
      where: { nonce: payload.nonce },
      select: { consumedAt: true, expiresAt: true, sessionBinding: true },
    });

    if (existing?.consumedAt) {
      return {
        ok: false,
        status: 409,
        error: "OAuth state has already been used",
        returnTo: fallbackReturnTo,
      };
    }

    if (existing && existing.sessionBinding !== input.sessionBinding) {
      return {
        ok: false,
        status: 403,
        error: "OAuth session binding mismatch",
        returnTo: fallbackReturnTo,
      };
    }

    return {
      ok: false,
      status: 400,
      error: "OAuth attempt expired or invalid",
      returnTo: fallbackReturnTo,
    };
  }

  const attempt = await prisma.oAuthAttempt.findUnique({
    where: { nonce: payload.nonce },
    select: {
      nonce: true,
      agencyId: true,
      clientId: true,
      initiatingUserId: true,
      provider: true,
      returnTo: true,
    },
  });

  if (!attempt) {
    return {
      ok: false,
      status: 400,
      error: "OAuth attempt not found",
      returnTo: fallbackReturnTo,
    };
  }

  return {
    ok: true,
    attempt: {
      ...attempt,
      returnTo: sanitizeReturnTo(attempt.returnTo),
    },
  };
}
