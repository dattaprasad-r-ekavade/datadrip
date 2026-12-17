import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { SignupForm } from "@/components/auth/signup-form";
import { isPublicSignupEnabled } from "@/lib/services/signup";

export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const session = await auth();
  if (session?.user) {
    redirect("/dashboard");
  }

  const signupEnabled = isPublicSignupEnabled();

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-br from-background via-background to-muted px-6 py-16">
      <div className="mx-auto flex w-full max-w-5xl flex-col items-center gap-12 lg:flex-row lg:items-start">
        <div className="max-w-xl space-y-6 text-center lg:text-left">
          <span className="inline-flex items-center rounded-full border border-border/60 px-3 py-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Free Agency Pilot Access
          </span>
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
            Test SuperAdverts with your own clients — free
          </h1>
          <p className="text-lg text-muted-foreground">
            Create an isolated agency workspace in 30 seconds. Connect Google Ads or Meta Ads
            client accounts via OAuth or authorized CSV/Google Sheets exports—no card or payment
            required.
          </p>
          <ul className="space-y-2 text-sm text-muted-foreground">
            <li>• Up to 10 isolated client workspaces</li>
            <li>• Google Ads &amp; Meta Ads ingestion (OAuth + CSV/Sheets)</li>
            <li>• Campaign assessments, keyword mining, reports &amp; MCP hub</li>
            <li>• Zero payment or credit card required during pilot</li>
          </ul>
        </div>

        {signupEnabled ? (
          <SignupForm />
        ) : (
          <div className="w-full max-w-md rounded-xl border border-border/60 bg-card p-8 text-center space-y-4">
            <h2 className="text-xl font-semibold">Pilot signups are currently invite-only</h2>
            <p className="text-sm text-muted-foreground">
              Request an invite and we will provision your agency workspace right away.
            </p>
            <Link
              href="/contact"
              className="inline-flex h-10 items-center justify-center rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground"
            >
              Request Pilot Access
            </Link>
          </div>
        )}
      </div>

      <footer className="mt-12 text-center text-sm text-muted-foreground">
        Need help onboarding an account?{" "}
        <Link href="/contact" className="underline">
          Talk to our team
        </Link>
      </footer>
    </div>
  );
}
