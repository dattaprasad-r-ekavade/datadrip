import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";

const contactSchema = z.object({
  name: z.string().trim().min(2, "Please enter your name").max(120),
  email: z.string().trim().email("Please enter a valid work email").max(200),
  agencyName: z.string().trim().max(150).optional(),
  clientCount: z.number().int().min(0).max(10000).optional(),
  message: z.string().trim().min(10, "Please tell us a bit about your agency").max(2000),
  website: z.string().optional(), // honeypot
});

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const rate = checkRateLimit(`public:contact:${ip}`, 5, 15 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many inquiries submitted. Please try again later." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
    );
  }

  try {
    const body = await request.json();
    const parsed = contactSchema.parse(body);

    // Honeypot triggered: accept silently without storing spam
    if (parsed.website && parsed.website.trim().length > 0) {
      return NextResponse.json({ success: true }, { status: 201 });
    }

    const inquiry = await prisma.contactInquiry.create({
      data: {
        name: parsed.name,
        email: parsed.email.toLowerCase(),
        agencyName: parsed.agencyName || null,
        clientCount: parsed.clientCount ?? null,
        message: parsed.message,
      },
      select: { id: true, createdAt: true },
    });

    return NextResponse.json({ success: true, id: inquiry.id }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: error.issues[0]?.message || "Invalid inquiry details" },
        { status: 400 }
      );
    }
    console.error("Failed to save contact inquiry:", error);
    return NextResponse.json({ error: "Failed to submit inquiry" }, { status: 500 });
  }
}
