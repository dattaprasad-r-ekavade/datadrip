import { NextRequest, NextResponse } from "next/server";
import {
  BillingService,
  verifyRazorpayWebhookSignature,
} from "@/lib/services/billing";

export async function POST(request: NextRequest) {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return NextResponse.json({ error: "Billing webhook secret is not configured" }, { status: 500 });
  }

  const rawBody = await request.text();
  const signature = request.headers.get("x-razorpay-signature");

  if (!verifyRazorpayWebhookSignature(rawBody, signature, webhookSecret)) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
  }

  try {
    const event = JSON.parse(rawBody);
    const result = await BillingService.applyWebhookEvent(event);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error("Billing webhook processing failed:", error);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 400 });
  }
}
