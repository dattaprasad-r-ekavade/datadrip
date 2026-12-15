import { NextResponse } from "next/server";
import { getCanonicalServerOrigin } from "@/lib/mcp/server-auth";
import { ALL_MCP_TOOL_NAMES } from "@/lib/mcp/server-tools";

export async function GET() {
  const origin = getCanonicalServerOrigin();

  return NextResponse.json(
    {
      issuer: origin,
      authorization_endpoint: `${origin}/api/mcp/oauth/authorize`,
      token_endpoint: `${origin}/api/mcp/oauth/token`,
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code"],
      response_types_supported: ["code"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [...ALL_MCP_TOOL_NAMES],
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=300",
      },
    }
  );
}
