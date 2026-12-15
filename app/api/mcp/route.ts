import { NextRequest, NextResponse } from "next/server";
import { checkDistributedRateLimit } from "@/lib/security/provider-rate-slot";
import {
  McpAuthError,
  authenticateMcpBearerToken,
} from "@/lib/mcp/server-auth";
import { dispatchMcpRequest, validateMcpOrigin } from "@/lib/mcp/protocol";

const MCP_PREAUTH_IP_LIMIT = 180;
const MCP_GRANT_RATE_LIMIT = 120;
const MCP_RATE_WINDOW_SECONDS = 60;

function extractClientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return (request.headers.get("x-real-ip")?.trim() || "unknown").slice(0, 64);
}

export async function POST(request: NextRequest) {
  const originCheck = validateMcpOrigin(request.headers.get("origin"));
  if (!originCheck.valid) {
    return NextResponse.json(
      { error: "Origin not allowed" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  // M10: Pre-auth rate limit strictly by bounded network identity (never arbitrary raw Authorization headers)
  const ipAddress = extractClientIp(request);
  const preAuthRate = await checkDistributedRateLimit({
    bucketKey: `mcp:ip:${ipAddress}`,
    limit: MCP_PREAUTH_IP_LIMIT,
    windowSeconds: MCP_RATE_WINDOW_SECONDS,
  });

  if (!preAuthRate.allowed) {
    return NextResponse.json(
      { error: "Too many MCP requests" },
      {
        status: 429,
        headers: {
          "Retry-After": String(preAuthRate.retryAfterSeconds),
          "X-RateLimit-Remaining": "0",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  let authCtx;
  try {
    authCtx = await authenticateMcpBearerToken(request.headers.get("authorization"));
  } catch (err) {
    if (err instanceof McpAuthError) {
      return NextResponse.json(
        { error: err.message },
        {
          status: err.httpStatus,
          headers: {
            "WWW-Authenticate": err.wwwAuthenticate,
            "Cache-Control": "no-store",
          },
        }
      );
    }
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Post-auth rate limit keyed by verified grantId
  const grantRate = await checkDistributedRateLimit({
    bucketKey: `mcp:grant:${authCtx.grantId ?? authCtx.agencyId}`,
    limit: MCP_GRANT_RATE_LIMIT,
    windowSeconds: MCP_RATE_WINDOW_SECONDS,
  });
  if (!grantRate.allowed) {
    return NextResponse.json(
      { error: "MCP grant rate limit exceeded" },
      {
        status: 429,
        headers: {
          "Retry-After": String(grantRate.retryAfterSeconds),
          "X-RateLimit-Remaining": "0",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  return dispatchMcpRequest(request, authCtx, { ipAddress });
}

function methodNotAllowed() {
  return NextResponse.json(
    { error: "Method Not Allowed. Use POST for MCP JSON-RPC requests." },
    {
      status: 405,
      headers: {
        Allow: "POST",
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function GET() {
  return methodNotAllowed();
}

export async function PUT() {
  return methodNotAllowed();
}

export async function DELETE() {
  return methodNotAllowed();
}

export async function PATCH() {
  return methodNotAllowed();
}
