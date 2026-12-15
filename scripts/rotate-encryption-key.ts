#!/usr/bin/env tsx
/**
 * Re-encrypts every `enc:v1:` value in the database from an old TOKEN_ENCRYPTION_KEY
 * to a new one (AES-256-GCM). Covers MetaAccount / GoogleAccount / ProviderAuthorization
 * tokens, AIProvider.apiKey, McpConnection.encryptedAuthConfig, and any other TEXT column
 * that holds an `enc:v1:` payload (all tables are scanned, not a fixed list).
 *
 * Inputs (environment, never CLI args, so keys stay out of shell history):
 *   TOKEN_ENCRYPTION_KEY_PREVIOUS  old key (base64, 32 bytes)
 *   TOKEN_ENCRYPTION_KEY           new key (base64, 32 bytes)
 *   TURSO_DATABASE_URL + TURSO_AUTH_TOKEN, or DATABASE_URL (file:...)
 *
 * Usage:
 *   npx tsx --env-file=.env.rotate scripts/rotate-encryption-key.ts           # dry run
 *   npx tsx --env-file=.env.rotate scripts/rotate-encryption-key.ts --apply   # write
 *
 * Safe to run more than once: values that already decrypt with the new key are skipped.
 * Each update is compare-and-swap on the old ciphertext, so a concurrent app write wins.
 * Exits non-zero if any value decrypts with neither key. Never prints secret values.
 */

import { createClient, type Client as LibSqlClient } from "@libsql/client";
import {
  decryptWithKey,
  encryptWithKey,
  isEncrypted,
  parseEncryptionKey,
} from "../lib/security/aes-gcm";

const SKIPPED_TABLES = new Set(["_prisma_migrations", "_turso_migrations"]);

export type ColumnReport = {
  table: string;
  column: string;
  found: number;
  rotated: number;
  alreadyNewKey: number;
  concurrentlyChanged: number;
  undecryptable: Array<string | number>;
};

export type RotationReport = {
  apply: boolean;
  columns: ColumnReport[];
  totals: Omit<ColumnReport, "table" | "column" | "undecryptable"> & { undecryptable: number };
};

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

async function listTextColumns(client: LibSqlClient) {
  const tables = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
  );
  const result: Array<{ table: string; column: string }> = [];
  for (const row of tables.rows) {
    const table = String(row.name);
    if (SKIPPED_TABLES.has(table)) continue;
    const info = await client.execute(`PRAGMA table_info(${quoteIdent(table)})`);
    for (const col of info.rows) {
      const type = String(col.type ?? "").toUpperCase();
      if (type === "" || type.includes("TEXT") || type.includes("CHAR") || type.includes("CLOB")) {
        result.push({ table, column: String(col.name) });
      }
    }
  }
  return result;
}

export async function rotateEncryptionKey(options: {
  client: LibSqlClient;
  oldKey: Buffer;
  newKey: Buffer;
  apply: boolean;
}): Promise<RotationReport> {
  const { client, oldKey, newKey, apply } = options;
  if (oldKey.equals(newKey)) {
    throw new Error("Old and new keys are identical. Generate a new key first.");
  }

  const columns: ColumnReport[] = [];

  for (const { table, column } of await listTextColumns(client)) {
    const t = quoteIdent(table);
    const c = quoteIdent(column);
    const rows = await client.execute(
      `SELECT rowid AS __rowid, ${c} AS __value FROM ${t} WHERE ${c} LIKE 'enc:v1:%'`
    );
    if (rows.rows.length === 0) continue;

    const report: ColumnReport = {
      table,
      column,
      found: 0,
      rotated: 0,
      alreadyNewKey: 0,
      concurrentlyChanged: 0,
      undecryptable: [],
    };

    for (const row of rows.rows) {
      const value = row.__value;
      const rowid = row.__rowid as string | number;
      if (typeof value !== "string" || !isEncrypted(value)) continue;
      report.found += 1;

      try {
        decryptWithKey(value, newKey);
        report.alreadyNewKey += 1;
        continue;
      } catch {
        // Not on the new key yet.
      }

      let plaintext: string;
      try {
        plaintext = decryptWithKey(value, oldKey);
      } catch {
        report.undecryptable.push(rowid);
        continue;
      }

      const reencrypted = encryptWithKey(plaintext, newKey);
      if (decryptWithKey(reencrypted, newKey) !== plaintext) {
        throw new Error(`Round-trip check failed for ${table}.${column} rowid=${rowid}`);
      }

      if (!apply) {
        report.rotated += 1;
        continue;
      }

      const update = await client.execute({
        sql: `UPDATE ${t} SET ${c} = ? WHERE rowid = ? AND ${c} = ?`,
        args: [reencrypted, rowid, value],
      });
      if (update.rowsAffected === 1) {
        report.rotated += 1;
      } else {
        report.concurrentlyChanged += 1;
      }
    }

    columns.push(report);
  }

  const totals = columns.reduce(
    (acc, r) => ({
      found: acc.found + r.found,
      rotated: acc.rotated + r.rotated,
      alreadyNewKey: acc.alreadyNewKey + r.alreadyNewKey,
      concurrentlyChanged: acc.concurrentlyChanged + r.concurrentlyChanged,
      undecryptable: acc.undecryptable + r.undecryptable.length,
    }),
    { found: 0, rotated: 0, alreadyNewKey: 0, concurrentlyChanged: 0, undecryptable: 0 }
  );

  return { apply, columns, totals };
}

async function main() {
  const apply = process.argv.includes("--apply");

  const oldKeyRaw = process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
  const newKeyRaw = process.env.TOKEN_ENCRYPTION_KEY;
  if (!oldKeyRaw || !newKeyRaw) {
    console.error("Set TOKEN_ENCRYPTION_KEY_PREVIOUS (old key) and TOKEN_ENCRYPTION_KEY (new key).");
    process.exit(1);
  }
  const oldKey = parseEncryptionKey(oldKeyRaw, "TOKEN_ENCRYPTION_KEY_PREVIOUS");
  const newKey = parseEncryptionKey(newKeyRaw, "TOKEN_ENCRYPTION_KEY");

  const url = process.env.TURSO_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error("Set TURSO_DATABASE_URL (+ TURSO_AUTH_TOKEN) or DATABASE_URL.");
    process.exit(1);
  }

  const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  const host = url.startsWith("file:") ? url : new URL(url).host;
  console.log(`${apply ? "APPLY" : "DRY RUN"} against ${host}`);

  try {
    const report = await rotateEncryptionKey({ client, oldKey, newKey, apply });
    for (const r of report.columns) {
      console.log(
        `${r.table}.${r.column}: found=${r.found} ${apply ? "rotated" : "would_rotate"}=${r.rotated} ` +
          `already_new=${r.alreadyNewKey} changed_concurrently=${r.concurrentlyChanged} ` +
          `undecryptable=${r.undecryptable.length}` +
          (r.undecryptable.length ? ` rowids=[${r.undecryptable.join(",")}]` : "")
      );
    }
    console.log("TOTALS", JSON.stringify(report.totals));

    if (report.totals.undecryptable > 0) {
      console.error("Some values decrypt with neither key. Check the keys before you remove the old one.");
      process.exit(2);
    }
    if (!apply) {
      console.log("Dry run only. Re-run with --apply to write.");
    }
  } finally {
    client.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
