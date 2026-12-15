import { NextResponse } from "next/server";
import {
  getCanonicalMcpResourceUri,
  getCanonicalServerOrigin,
} from "@/lib/mcp/server-auth";
import { ALL_MCP_TOOL_NAMES } from "@/lib/mcp/server-tools";

export async function GET() {
  const origin = getCanonicalServerOrigin();
  const resource = getCanonicalMcpResourceUri();

  return NextResponse.json(
    {
      resource,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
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
