import { timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";
import { env } from "@/lib/env";

const MIN_CRON_SECRET_LENGTH = 16;

export interface CronAuthResult {
  ok: boolean;
  status: 200 | 401 | 500;
  error?: string;
}

export function verifyCronAuthorization(request: NextRequest): CronAuthResult {
  const configuredSecret = env.CRON_SECRET?.trim();
  if (!configuredSecret || configuredSecret.length < MIN_CRON_SECRET_LENGTH) {
    return {
      ok: false,
      status: 500,
      error: "Cron endpoint is misconfigured",
    };
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const providedToken = authHeader.slice("Bearer ".length).trim();
  const expectedBuf = Buffer.from(configuredSecret, "utf8");
  const providedBuf = Buffer.from(providedToken, "utf8");

  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  return { ok: true, status: 200 };
}
