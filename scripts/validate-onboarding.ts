/**
 * Isolated onboarding validation using synthetic credentials, a fresh temporary
 * SQLite database, and mocked HTTP. Never loads .env files.
 * Run: npx tsx scripts/validate-onboarding.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

async function main() {
  const fixtureDirectory = mkdtempSync(join(tmpdir(), "superadverts-onboarding-"));
  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: `file:${join(fixtureDirectory, "validation.db").replaceAll("\\", "/")}`,
    NEXTAUTH_SECRET: "synthetic-session-secret-32-chars",
    NEXTAUTH_URL: "http://localhost:3000",
    TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    OAUTH_STATE_SECRET: "synthetic-oauth-state-secret-32-chars",
    GOOGLE_CLIENT_ID: "synthetic-client-id",
    GOOGLE_CLIENT_SECRET: "synthetic-client-secret",
    GOOGLE_REDIRECT_URI: "http://localhost:3000/api/integrations/google-ads/callback",
    META_APP_ID: "synthetic-app-id",
    META_APP_SECRET: "synthetic-app-secret",
    META_REDIRECT_URI: "http://localhost:3000/api/integrations/meta/callback",
    META_API_VERSION: "v22.0",
    META_SCOPES: "ads_read",
  });
  delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  const calls: Array<{ url: URL; headers: Headers }> = [];
  let responder: (url: URL, init?: RequestInit) => Response = () => {
    throw new Error("Unexpected HTTP request in isolated validation");
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    );
    calls.push({ url, headers: new Headers(init?.headers) });
    return responder(url, init);
  };

  // Import env before Prisma so Prisma's dotenv loader does not inject local .env values
  await import("../lib/env");
  const { prisma } = await import("../lib/prisma");
  try {
    const google = await import("../lib/integrations/google-ads");
    const meta = await import("../lib/integrations/meta");
    const state = await import("../lib/integrations/oauth-state");
    const crypto = await import("../lib/security/encryption");
    const { SyncService } = await import("../lib/services/sync");
    const { ClientService } = await import("../lib/services/client");
    const pass = (label: string) => console.log(`PASS: ${label}`);

    const authUrl = new URL(google.buildGoogleAuthUrl("synthetic-state"));
    assert.equal(authUrl.searchParams.get("access_type"), "offline");
    assert.equal(authUrl.searchParams.get("scope"), "https://www.googleapis.com/auth/adwords");
    assert.equal(authUrl.searchParams.get("client_secret"), null);
    assert.equal(
      new URL(meta.buildMetaAuthUrl("synthetic-state")).searchParams.get("scope"),
      "ads_read"
    );
    pass("Authorization URLs support Google offline consent and least-privilege Meta ads_read");

    const migrations = [
      "prisma/migrations/0001_init/migration.sql",
      "prisma/migrations/20260108162310_add_invitations_and_pricing_tier/migration.sql",
      "prisma/migrations/20261215120000_add_oauth_attempts_and_metric_fields/migration.sql",
      "prisma/migrations/20261215133000_add_sync_freshness_import_source_and_contact/migration.sql",
      "prisma/migrations/20261215141000_add_tier3a_core_models/migration.sql",
      "prisma/migrations/20261215143000_add_tier3b_jobs_audit_copy_research/migration.sql",
    ];
    for (const file of migrations) {
      const sql = readFileSync(join(process.cwd(), file), "utf8");
      for (const statement of sql.split(";").map((part) => part.trim()).filter(Boolean)) {
        await prisma.$executeRawUnsafe(statement);
      }
    }

    const attempt = await state.createOAuthAttempt({
      provider: "google-ads",
      agencyId: "fixture-agency",
      clientId: "fixture-client",
      initiatingUserId: "fixture-user",
      returnTo: "/dashboard/clients",
    });
    const firstUse = await state.consumeOAuthAttempt({
      stateParam: attempt.state,
      provider: "google-ads",
      currentUserId: "fixture-user",
      sessionBinding: attempt.sessionBinding,
    });
    assert.equal(firstUse.ok, true);
    const replayUse = await state.consumeOAuthAttempt({
      stateParam: attempt.state,
      provider: "google-ads",
      currentUserId: "fixture-user",
      sessionBinding: attempt.sessionBinding,
    });
    assert.equal(replayUse.ok, false);
    if (!replayUse.ok) assert.equal(replayUse.status, 409);
    pass("OAuth attempts enforce single-use nonce consumption and session binding");

    const cipher = crypto.encryptString("synthetic-access-token");
    assert.notEqual(cipher, "synthetic-access-token");
    assert.equal(crypto.decryptString(cipher), "synthetic-access-token");
    const parts = cipher.split(":");
    const ciphertext = Buffer.from(parts[4], "base64");
    ciphertext[0] ^= 1;
    parts[4] = ciphertext.toString("base64");
    assert.throws(() => crypto.decryptString(parts.join(":")));
    pass("Token encryption round-trips and rejects modified ciphertext");

    await prisma.agency.create({ data: { id: "fixture-agency", name: "Fixture Agency" } });
    await prisma.client.create({
      data: { id: "fixture-client", agencyId: "fixture-agency", name: "Fixture Client" },
    });
    await prisma.googleAccount.create({
      data: {
        clientId: "fixture-client",
        customerId: "1234567890",
        accessToken: "synthetic-access-token",
        refreshToken: "synthetic-refresh-token",
        tokenExpiry: new Date(Date.now() + 3600_000),
      },
    });

    const stored = await prisma.$queryRawUnsafe<
      Array<{ accessToken: string; refreshToken: string }>
    >('SELECT "accessToken", "refreshToken" FROM "GoogleAccount"');
    assert.ok(crypto.isEncrypted(stored[0].accessToken));
    assert.ok(crypto.isEncrypted(stored[0].refreshToken));
    const direct = await prisma.googleAccount.findUnique({
      where: { clientId: "fixture-client" },
    });
    assert.equal(direct?.accessToken, "synthetic-access-token");

    const nested = await prisma.client.findUnique({
      where: { id: "fixture-client" },
      include: { googleAccount: true },
    });
    assert.equal(nested?.googleAccount?.accessToken, "synthetic-access-token");
    pass("Direct and nested credential reads decrypt cleanly while remaining encrypted at rest");

    const browserResult = await ClientService.getById("fixture-client");
    const serialized = JSON.stringify(browserResult);
    assert.ok(!serialized.includes('"accessToken"'));
    assert.ok(!serialized.includes('"refreshToken"'));
    pass("Client detail DTO strips accessToken and refreshToken fields");

    calls.length = 0;
    responder = (url) => {
      assert.equal(url.hostname, "googleads.googleapis.com");
      assert.ok(!url.pathname.startsWith("/v18/"), "Google Ads must not call sunset v18");
      return new Response(JSON.stringify([{ results: [] }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const sync = await SyncService.syncClient("fixture-client");
    assert.equal(sync.google.success, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.get("Authorization"), "Bearer synthetic-access-token");
    assert.equal(calls[0].headers.get("developer-token"), null);
    pass("Sync sends decrypted plaintext Bearer tokens on supported Google Ads API without mandatory developer-token");

    calls.length = 0;
    responder = (url, init) => {
      assert.equal(url.href, "https://oauth2.googleapis.com/token");
      const form = new URLSearchParams(String(init?.body));
      assert.equal(form.get("grant_type"), "refresh_token");
      assert.equal(form.get("refresh_token"), "synthetic-refresh-token");
      return new Response(
        JSON.stringify({
          access_token: "synthetic-new-access-token",
          expires_in: 3600,
          token_type: "Bearer",
        })
      );
    };
    assert.equal(
      (await google.refreshGoogleToken("synthetic-refresh-token")).access_token,
      "synthetic-new-access-token"
    );
    pass("Google refresh helper forms the expected request with a stored refresh token");
  } finally {
    globalThis.fetch = originalFetch;
    await prisma.$disconnect();
    try {
      rmSync(fixtureDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows may briefly retain SQLite handle after disconnect
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Validation failed");
  process.exitCode = 1;
});
