import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkDistributedRateLimit } from "@/lib/security/provider-rate-slot";
import {
  McpAuthError,
  exchangeOAuthAuthorizationCode,
} from "@/lib/mcp/server-auth";

const TOKEN_RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
} as const;

const tokenExchangeSchema = z.object({
  grant_type: z.string().min(1),
  code: z.string().min(1),
  code_verifier: z.string().min(43).max(128),
  redirect_uri: z.string().url(),
  resource: z.string().url(),
  client_id: z.string().trim().min(1),
});

async function parseTokenRequestBody(
  request: NextRequest
): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const text = await request.text();
    const params = new URLSearchParams(text);
    const obj: Record<string, string> = {};
    params.forEach((value, key) => {
      obj[key] = value;
    });
    return obj;
  }
  return (await request.json()) as Record<string, unknown>;
}

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown";

  const rate = await checkDistributedRateLimit({
    bucketKey: `mcp:oauth:token:${ip}`,
    limit: 60,
    windowSeconds: 60,
  });

  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: "temporarily_unavailable",
        error_description: "Rate limit exceeded on token endpoint",
      },
      {
        status: 429,
        headers: {
          ...TOKEN_RESPONSE_HEADERS,
          "Retry-After": String(rate.retryAfterSeconds),
        },
      }
    );
  }

  let rawBody: Record<string, unknown>;
  try {
    rawBody = await parseTokenRequestBody(request);
  } catch {
    return NextResponse.json(
      { error: "invalid_request", error_description: "Malformed request body" },
      { status: 400, headers: TOKEN_RESPONSE_HEADERS }
    );
  }

  if (rawBody.grant_type !== "authorization_code") {
    return NextResponse.json(
      {
        error: "unsupported_grant_type",
        error_description: "Only grant_type=authorization_code is supported",
      },
      { status: 400, headers: TOKEN_RESPONSE_HEADERS }
    );
  }

  const parsed = tokenExchangeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_request",
        error_description: "Missing or invalid OAuth token parameters",
      },
      { status: 400, headers: TOKEN_RESPONSE_HEADERS }
    );
  }

  try {
    const tokenRes = await exchangeOAuthAuthorizationCode({
      code: parsed.data.code,
      codeVerifier: parsed.data.code_verifier,
      redirectUri: parsed.data.redirect_uri,
      resource: parsed.data.resource,
      clientId: parsed.data.client_id,
    });

    return NextResponse.json(
      {
        access_token: tokenRes.access_token,
        token_type: tokenRes.token_type,
        expires_in: tokenRes.expires_in,
        scope: tokenRes.scope,
      },
      { status: 200, headers: TOKEN_RESPONSE_HEADERS }
    );
  } catch (err) {
    if (err instanceof McpAuthError) {
      return NextResponse.json(
        { error: err.oauthError, error_description: err.message },
        { status: err.httpStatus, headers: TOKEN_RESPONSE_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "invalid_grant", error_description: "Token exchange failed" },
      { status: 400, headers: TOKEN_RESPONSE_HEADERS }
    );
  }
}
