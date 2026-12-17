import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { compare } from "bcryptjs";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-signup-"));
const dbPath = path.join(tempDir, "signup.db").replace(/\\/g, "/");
process.env.DATABASE_URL = `file:${dbPath}`;
process.env.NEXTAUTH_SECRET = "signup-test-nextauth-secret-32chars-long";
process.env.OAUTH_STATE_SECRET = "signup-test-oauth-state-secret-32chars";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
delete process.env.TURSO_DATABASE_URL;
delete process.env.TURSO_AUTH_TOKEN;

let prismaClient: typeof import("../lib/prisma").prisma;
let signupModule: typeof import("../lib/services/signup");
let quotaModule: typeof import("../lib/services/quotas");

before(async () => {
  execFileSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["prisma", "migrate", "deploy"],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: `file:${dbPath}` },
      stdio: "pipe",
      shell: process.platform === "win32",
    }
  );
  ({ prisma: prismaClient } = await import("../lib/prisma"));
  signupModule = await import("../lib/services/signup");
  quotaModule = await import("../lib/services/quotas");
});

after(async () => {
  await prismaClient?.$disconnect();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows may briefly keep SQLite WAL locked
  }
});

test("registerFreePilotAgency creates isolated FREE_PILOT agency, ADMIN user, quota override, and ignores privilege escalation", async () => {
  const result = await signupModule.registerFreePilotAgency({
    name: "Neha Kulkarni",
    agencyName: "Pune Growth Lab",
    email: "  Neha@PuneGrowth.in ",
    password: "StrongPassword!123",
    // Malicious extra fields must be ignored
    role: "SUPER_ADMIN",
    isSuperAdmin: true,
    agencyId: "hijack-agency-id",
  });

  assert.equal(result.user.email, "neha@punegrowth.in");
  assert.equal(result.user.role, "ADMIN");
  assert.equal(result.agency.billingStatus, "FREE_PILOT");
  assert.equal(result.agency.plan, "STARTER");
  assert.notEqual(result.agency.id, "hijack-agency-id");

  const dbUser = await prismaClient.user.findUnique({
    where: { id: result.user.id },
  });
  assert.ok(dbUser);
  assert.equal(dbUser.isSuperAdmin, false);
  assert.equal(dbUser.role, "ADMIN");
  assert.ok(dbUser.hashedPassword);
  assert.equal(await compare("StrongPassword!123", dbUser.hashedPassword), true);

  const limits = await quotaModule.QuotaService.getEffectiveLimits(result.agency.id);
  assert.equal(limits.clientLimit, signupModule.FREE_PILOT_QUOTA_DEFAULTS.clientLimit);
  assert.equal(limits.aiCredits, signupModule.FREE_PILOT_QUOTA_DEFAULTS.aiCredits);
  assert.equal(limits.source, "plan_with_override");

  const auditLogs = await prismaClient.auditLog.findMany({
    where: { agencyId: result.agency.id, action: "agency.free_pilot_signup" },
  });
  assert.equal(auditLogs.length, 1);
});

test("registerFreePilotAgency rejects duplicate email (case-insensitive) without creating an orphan agency", async () => {
  const agenciesBefore = await prismaClient.agency.count();

  await assert.rejects(
    () =>
      signupModule.registerFreePilotAgency({
        name: "Duplicate User",
        agencyName: "Orphan Agency",
        email: "NEHA@PUNEGROWTH.IN",
        password: "AnotherStrongPassword!1",
      }),
    (err: unknown) => {
      assert.ok(err instanceof signupModule.SignupError);
      assert.equal(err.status, 409);
      return true;
    }
  );

  const agenciesAfter = await prismaClient.agency.count();
  assert.equal(agenciesAfter, agenciesBefore);
});

test("registerFreePilotAgency validates password length and respects ALLOW_PUBLIC_SIGNUP=false", async () => {
  await assert.rejects(
    () =>
      signupModule.registerFreePilotAgency({
        name: "Short Pass",
        agencyName: "Test Agency",
        email: "short@example.com",
        password: "123",
      }),
    (err: unknown) => {
      assert.ok(err instanceof signupModule.SignupError);
      assert.equal(err.status, 400);
      return true;
    }
  );

  const prev = process.env.ALLOW_PUBLIC_SIGNUP;
  process.env.ALLOW_PUBLIC_SIGNUP = "false";
  try {
    await assert.rejects(
      () =>
        signupModule.registerFreePilotAgency({
          name: "Paused Signup",
          agencyName: "Paused Agency",
          email: "paused@example.com",
          password: "ValidPassword123!",
        }),
      (err: unknown) => {
        assert.ok(err instanceof signupModule.SignupError);
        assert.equal(err.status, 403);
        return true;
      }
    );
  } finally {
    if (prev === undefined) {
      delete process.env.ALLOW_PUBLIC_SIGNUP;
    } else {
      process.env.ALLOW_PUBLIC_SIGNUP = prev;
    }
  }
});
