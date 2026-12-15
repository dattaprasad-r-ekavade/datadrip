import { createHmac, timingSafeEqual } from "crypto";
import type { PlanTier } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const INDIA_GST_RATE = 0.18;

export interface GstBreakdown {
  baseAmountInr: number;
  gstAmountInr: number;
  totalInr: number;
}

export function computeIndianGst(baseAmountInr: number): GstBreakdown {
  const base = Math.max(0, Number(baseAmountInr));
  const gst = Math.round(base * INDIA_GST_RATE * 100) / 100;
  const total = Math.round((base + gst) * 100) / 100;
  return { baseAmountInr: base, gstAmountInr: gst, totalInr: total };
}

export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signature: string | null | undefined,
  webhookSecret: string | null | undefined
): boolean {
  if (!signature || !webhookSecret) {
    return false;
  }
  const expected = createHmac("sha256", webhookSecret).update(rawBody, "utf8").digest("hex");
  const sigBuf = Buffer.from(signature.trim(), "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  return sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf);
}

export function verifyRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string | null | undefined,
  keySecret: string | null | undefined
): boolean {
  if (!signature || !keySecret) {
    return false;
  }
  const expected = createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`, "utf8")
    .digest("hex");
  const sigBuf = Buffer.from(signature.trim(), "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  return sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf);
}

export function isSelfServiceBillingEnabled(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

export class BillingService {
  static async createCheckoutOrder(input: {
    agencyId: string;
    planTier: PlanTier;
    baseAmountInr: number;
  }) {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) {
      throw new Error("Self-service Razorpay checkout is not configured (manual pilot billing active).");
    }

    const { baseAmountInr, gstAmountInr, totalInr } = computeIndianGst(input.baseAmountInr);
    const amountPaise = Math.round(totalInr * 100);
    const invoiceNumber = `INV-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;

    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const response = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: "INR",
        receipt: invoiceNumber,
        notes: {
          agencyId: input.agencyId,
          planTier: input.planTier,
        },
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Razorpay order creation failed: ${text}`);
    }

    const order = (await response.json()) as { id: string; amount: number; currency: string };

    const invoice = await prisma.billingInvoice.create({
      data: {
        agencyId: input.agencyId,
        invoiceNumber,
        planTier: input.planTier,
        amountInr: baseAmountInr,
        gstAmountInr,
        totalInr,
        currency: "INR",
        status: "OPEN",
        providerOrderId: order.id,
      },
    });

    return {
      orderId: order.id,
      amountPaise: order.amount,
      currency: order.currency,
      keyId,
      invoice,
    };
  }

  static async applyWebhookEvent(event: {
    event: string;
    payload?: {
      payment?: {
        entity?: {
          id?: string;
          order_id?: string;
          notes?: { agencyId?: string; planTier?: PlanTier };
        };
      };
      subscription?: {
        entity?: {
          id?: string;
          notes?: { agencyId?: string; planTier?: PlanTier };
        };
      };
    };
  }) {
    const payment = event.payload?.payment?.entity;
    const subscription = event.payload?.subscription?.entity;

    if (event.event === "payment.captured" && payment?.order_id) {
      const invoice = await prisma.billingInvoice.findFirst({
        where: { providerOrderId: payment.order_id },
      });
      if (invoice) {
        if (invoice.status === "PAID") {
          return { handled: true, action: "already_paid", agencyId: invoice.agencyId };
        }

        const newerPaidInvoice = await prisma.billingInvoice.findFirst({
          where: {
            agencyId: invoice.agencyId,
            status: "PAID",
            id: { not: invoice.id },
            issuedAt: { gt: invoice.issuedAt },
          },
          select: { id: true },
        });

        await prisma.$transaction(async (tx) => {
          await tx.billingInvoice.update({
            where: { id: invoice.id },
            data: {
              status: "PAID",
              providerPaymentId: payment.id ?? null,
              paidAt: new Date(),
            },
          });

          if (!newerPaidInvoice) {
            await tx.agency.update({
              where: { id: invoice.agencyId },
              data: {
                plan: invoice.planTier,
                billingStatus: "ACTIVE",
              },
            });
          }
        });

        return {
          handled: true,
          action: newerPaidInvoice ? "paid_superseded_invoice" : "activated",
          agencyId: invoice.agencyId,
        };
      }
    }

    if (event.event === "payment.failed" && payment?.order_id) {
      const invoice = await prisma.billingInvoice.findFirst({
        where: { providerOrderId: payment.order_id },
      });
      if (invoice) {
        // Monotonic transition: never regress an already PAID invoice to FAILED
        if (invoice.status === "PAID") {
          return { handled: true, action: "ignored_already_paid", agencyId: invoice.agencyId };
        }

        const newerPaidInvoice = await prisma.billingInvoice.findFirst({
          where: {
            agencyId: invoice.agencyId,
            status: "PAID",
            issuedAt: { gte: invoice.issuedAt },
          },
          select: { id: true },
        });

        await prisma.$transaction(async (tx) => {
          await tx.billingInvoice.update({
            where: { id: invoice.id },
            data: { status: "FAILED" },
          });

          if (!newerPaidInvoice) {
            await tx.agency.update({
              where: { id: invoice.agencyId },
              data: { billingStatus: "PAST_DUE" },
            });
          }
        });

        return {
          handled: true,
          action: newerPaidInvoice ? "failed_superseded_invoice" : "past_due",
          agencyId: invoice.agencyId,
        };
      }
    }

    if (event.event === "subscription.cancelled" && subscription?.notes?.agencyId) {
      const agency = await prisma.agency.findUnique({
        where: { id: subscription.notes.agencyId },
        select: { id: true, razorpaySubscriptionId: true },
      });
      if (!agency) {
        return { handled: false, action: "ignored" };
      }
      if (
        agency.razorpaySubscriptionId &&
        subscription.id &&
        agency.razorpaySubscriptionId !== subscription.id
      ) {
        return { handled: true, action: "ignored_stale_subscription", agencyId: agency.id };
      }
      await prisma.agency.update({
        where: { id: agency.id },
        data: { billingStatus: "CANCELLED" },
      });
      return { handled: true, action: "cancelled", agencyId: agency.id };
    }

    return { handled: false, action: "ignored" };
  }
}
