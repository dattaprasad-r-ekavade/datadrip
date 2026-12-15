import { NextRequest, NextResponse } from "next/server";
import { InvitationService } from "@/lib/services/invitations";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";

const INVITE_ACCEPT_LIMIT = 10;
const INVITE_ACCEPT_WINDOW_MS = 15 * 60 * 1000;

export async function POST(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rateCheck = checkRateLimit(
    `invite:accept:${clientIp}`,
    INVITE_ACCEPT_LIMIT,
    INVITE_ACCEPT_WINDOW_MS
  );
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      {
        status: 429,
        headers: { "Retry-After": String(rateCheck.retryAfterSeconds) },
      }
    );
  }

  try {
    const body = (await request.json()) as {
      token?: string;
      password?: string;
      name?: string;
    };

    if (!body.token || !body.password) {
      return NextResponse.json({ error: "Token and password required" }, { status: 400 });
    }

    const user = await InvitationService.accept(body.token, body.password, body.name);
    return NextResponse.json({ success: true, userId: user.id });
  } catch (error) {
    console.error("Invitation acceptance failed:", error);
    return NextResponse.json({ error: "Failed to accept invitation" }, { status: 400 });
  }
}
