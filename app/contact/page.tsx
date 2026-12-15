"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

export default function ContactPage() {
  const [form, setForm] = useState({
    name: "",
    email: "",
    agencyName: "",
    clientCount: "",
    message: "",
    website: "", // honeypot
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    try {
      const parsedCount = form.clientCount.trim() ? Number(form.clientCount) : undefined;
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name,
          email: form.email,
          agencyName: form.agencyName || undefined,
          clientCount:
            parsedCount !== undefined && Number.isFinite(parsedCount)
              ? Math.max(0, Math.floor(parsedCount))
              : undefined,
          message: form.message,
          website: form.website,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || "Could not submit your request.");
      }

      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit your request.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <div className="container mx-auto flex h-16 items-center justify-between px-4">
          <Link href="/" className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary">
              <Zap className="h-5 w-5 text-primary-foreground" />
            </div>
            <span className="text-xl font-bold">SuperAdverts</span>
          </Link>
          <Button variant="ghost" asChild>
            <Link href="/">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to Home
            </Link>
          </Button>
        </div>
      </header>

      <main className="container mx-auto max-w-2xl px-4 py-12">
        <Card className="border-border/60">
          <CardHeader>
            <CardTitle className="text-2xl">Request Pilot Access</CardTitle>
            <CardDescription>
              Tell us about your agency and ad accounts. We onboard early Indian agency pilots
              directly—starting with either authorized Google/Meta exports or live API sync.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {submitted ? (
              <div className="space-y-4 py-6 text-center">
                <CheckCircle2 className="mx-auto h-12 w-12 text-green-600" />
                <h2 className="text-xl font-semibold">Inquiry received</h2>
                <p className="text-sm text-muted-foreground">
                  Thank you. We&apos;ve recorded your pilot request and will follow up at{" "}
                  <strong className="text-foreground">{form.email}</strong>.
                </p>
                <Button asChild variant="outline">
                  <Link href="/">Return to Home</Link>
                </Button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Your Name *
                    <Input
                      required
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="Aarav Mehta"
                    />
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Work Email *
                    <Input
                      required
                      type="email"
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      placeholder="you@agency.in"
                    />
                  </label>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Agency Name
                    <Input
                      value={form.agencyName}
                      onChange={(e) => setForm({ ...form, agencyName: e.target.value })}
                      placeholder="Your Agency Pvt. Ltd."
                    />
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Active Ad Clients
                    <Input
                      type="number"
                      min={0}
                      max={10000}
                      value={form.clientCount}
                      onChange={(e) => setForm({ ...form, clientCount: e.target.value })}
                      placeholder="10"
                    />
                  </label>
                </div>

                {/* Honeypot anti-spam field */}
                <div className="hidden" aria-hidden="true">
                  <label>
                    Website
                    <input
                      type="text"
                      tabIndex={-1}
                      autoComplete="off"
                      value={form.website}
                      onChange={(e) => setForm({ ...form, website: e.target.value })}
                    />
                  </label>
                </div>

                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  What reporting or campaign workflow do you want to simplify? *
                  <textarea
                    required
                    minLength={10}
                    rows={4}
                    className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                    value={form.message}
                    onChange={(e) => setForm({ ...form, message: e.target.value })}
                    placeholder="e.g., Weekly Google + Meta lead reports for 12 clients, flagging rising CPL early..."
                  />
                </label>

                {error && <p className="text-sm text-destructive">{error}</p>}

                <Button type="submit" disabled={isSubmitting} className="w-full">
                  {isSubmitting ? "Submitting..." : "Request Pilot Invite"}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
