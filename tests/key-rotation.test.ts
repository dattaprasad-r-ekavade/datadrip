import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createClient } from "@libsql/client";
import { decryptWithKey, encryptWithKey } from "../lib/security/aes-gcm";
import { rotateEncryptionKey } from "../scripts/rotate-encryption-key";

const oldKey = randomBytes(32);
const newKey = randomBytes(32);

process.env.NEXTAUTH_SECRET = "test-nextauth-secret-key-rotation-32chars";
process.env.OAUTH_STATE_SECRET = "test-oauth-state-secret-key-rotation";
process.env.TOKEN_ENCRYPTION_KEY = newKey.toString("base64");
process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS = oldKey.toString("base64");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "superadverts-key-rotation-"));
const dbUrl = `file:${path.join(tempDir, "rotation.db").replace(/\\/g, "/")}`;

after(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows can keep the libSQL file locked briefly; a leftover temp dir is harmless.
  }
});

test("decryptString falls back to TOKEN_ENCRYPTION_KEY_PREVIOUS; encryptString uses the new key", async () => {
  const encryption = await import("../lib/security/encryption");
  const { env } = await import("../lib/env");

  const legacy = encryptWithKey("legacy-refresh-token", oldKey);
  assert.equal(encryption.decryptString(legacy), "legacy-refresh-token");

  const fresh = encryption.encryptString("fresh-access-token");
  assert.equal(decryptWithKey(fresh, newKey), "fresh-access-token");
  assert.throws(() => decryptWithKey(fresh, oldKey));

  const saved = env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
  env.TOKEN_ENCRYPTION_KEY_PREVIOUS = undefined;
  try {
    assert.throws(() => encryption.decryptString(legacy));
  } finally {
    env.TOKEN_ENCRYPTION_KEY_PREVIOUS = saved;
  }
});

test("rotateEncryptionKey re-encrypts every enc:v1 column, is idempotent, and reports bad rows", async () => {
  const client = createClient({ url: dbUrl });
  try {
    await client.execute(
      `CREATE TABLE "GoogleAccount" ("id" TEXT PRIMARY KEY, "accessToken" TEXT, "refreshToken" TEXT, "name" TEXT)`
    );
    await client.execute(`CREATE TABLE "McpConnection" ("id" TEXT PRIMARY KEY, "encryptedAuthConfig" TEXT)`);
    await client.execute(`CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY, "checksum" TEXT)`);

    const authJson = JSON.stringify({ bearerToken: "crm-token", boundOrigin: "https://crm.example.com" });
    await client.execute({
      sql: `INSERT INTO "GoogleAccount" VALUES (?, ?, ?, ?)`,
      args: ["g1", encryptWithKey("access-1", oldKey), encryptWithKey("refresh-1", oldKey), "plain name"],
    });
    await client.execute({
      sql: `INSERT INTO "GoogleAccount" VALUES (?, ?, ?, ?)`,
      args: ["g2", encryptWithKey("access-2", newKey), null, "already rotated"],
    });
    await client.execute({
      sql: `INSERT INTO "McpConnection" VALUES (?, ?)`,
      args: ["m1", encryptWithKey(authJson, oldKey)],
    });

    // Dry run writes nothing.
    const dry = await rotateEncryptionKey({ client, oldKey, newKey, apply: false });
    assert.equal(dry.totals.rotated, 3);
    assert.equal(dry.totals.alreadyNewKey, 1);
    const untouched = await client.execute(`SELECT "accessToken" FROM "GoogleAccount" WHERE id = 'g1'`);
    assert.equal(decryptWithKey(String(untouched.rows[0].accessToken), oldKey), "access-1");

    const applied = await rotateEncryptionKey({ client, oldKey, newKey, apply: true });
    assert.equal(applied.totals.rotated, 3);
    assert.equal(applied.totals.undecryptable, 0);

    const g1 = (await client.execute(`SELECT * FROM "GoogleAccount" WHERE id = 'g1'`)).rows[0];
    assert.equal(decryptWithKey(String(g1.accessToken), newKey), "access-1");
    assert.equal(decryptWithKey(String(g1.refreshToken), newKey), "refresh-1");
    assert.equal(g1.name, "plain name");
    const m1 = (await client.execute(`SELECT * FROM "McpConnection" WHERE id = 'm1'`)).rows[0];
    assert.equal(decryptWithKey(String(m1.encryptedAuthConfig), newKey), authJson);

    // Second run is a no-op.
    const again = await rotateEncryptionKey({ client, oldKey, newKey, apply: true });
    assert.equal(again.totals.rotated, 0);
    assert.equal(again.totals.alreadyNewKey, 4);

    // A value under an unknown key is reported, not overwritten.
    const foreign = encryptWithKey("foreign", randomBytes(32));
    await client.execute({ sql: `INSERT INTO "McpConnection" VALUES (?, ?)`, args: ["m2", foreign] });
    const bad = await rotateEncryptionKey({ client, oldKey, newKey, apply: true });
    assert.equal(bad.totals.undecryptable, 1);
    const m2 = (await client.execute(`SELECT * FROM "McpConnection" WHERE id = 'm2'`)).rows[0];
    assert.equal(m2.encryptedAuthConfig, foreign);

    await assert.rejects(rotateEncryptionKey({ client, oldKey, newKey: oldKey, apply: false }));
  } finally {
    client.close();
  }
});
