#!/usr/bin/env tsx
/**
 * Local/dev-only helper to seed demo users & clients into a non-production libSQL/Turso database.
 * NEVER run against production. Requires explicit `--allow-demo-seed` flag and non-production NODE_ENV.
 *
 * For schema migrations, use: npx tsx scripts/run-turso-migration.ts
 */

import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { hash } from "bcryptjs";
import * as dotenv from "dotenv";
import * as path from "path";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

async function main() {
  const allowDemoSeed = process.argv.includes("--allow-demo-seed");
  if (process.env.NODE_ENV === "production" || !allowDemoSeed) {
    console.error(
      "Refusing to run demo seed script. This script is restricted to non-production environments and requires `--allow-demo-seed`."
    );
    process.exit(1);
  }

  const tursoUrl = process.env.TURSO_DATABASE_URL;
  const tursoToken = process.env.TURSO_AUTH_TOKEN;

  if (!tursoUrl || !tursoToken) {
    console.error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be set");
    process.exit(1);
  }

  console.log("Connecting to non-production Turso/libSQL database...");

  const adapter = new PrismaLibSql({
    url: tursoUrl,
    authToken: tursoToken,
  });

  const prisma = new PrismaClient({ adapter });

  try {
    await prisma.$queryRaw`SELECT 1`;
    console.log("Connected successfully.\n");

    const userCount = await prisma.user.count();
    if (userCount > 0) {
      console.log(`Database already has ${userCount} users. Skipping demo seed.`);
      return;
    }

    const demoPassword = process.env.DEMO_SEED_PASSWORD;
    if (!demoPassword || demoPassword.length < 12) {
      console.error("Set DEMO_SEED_PASSWORD (>= 12 chars) to seed non-production demo accounts.");
      process.exit(1);
    }

    console.log("Creating non-production demo seed data...\n");

    const demoAgency = await prisma.agency.create({
      data: {
        name: "Demo Marketing Agency",
      },
    });

    const hashedPassword = await hash(demoPassword, 10);

    await prisma.user.create({
      data: {
        email: "admin@superadverts.io",
        name: "Super Admin",
        hashedPassword,
        role: "SUPER_ADMIN",
        isSuperAdmin: true,
      },
    });

    await prisma.user.create({
      data: {
        email: "demo@superadverts.io",
        name: "Demo Agency Admin",
        hashedPassword,
        role: "ADMIN",
        agencyId: demoAgency.id,
      },
    });

    await prisma.client.create({
      data: {
        name: "Fashion Boutique Co.",
        agencyId: demoAgency.id,
      },
    });

    await prisma.client.create({
      data: {
        name: "TechStart Inc.",
        agencyId: demoAgency.id,
      },
    });

    console.log("Non-production demo seed complete.");
  } catch (error) {
    console.error("Error seeding non-production database:", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();
