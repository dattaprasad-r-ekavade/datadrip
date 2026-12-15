import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

/**
 * Pure AES-256-GCM helpers for the `enc:v1:` payload format.
 * No env access here, so scripts (for example key rotation) can pass explicit keys.
 */

export const ENCRYPTION_PREFIX = "enc:v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const isEncrypted = (value: string) => value.startsWith(ENCRYPTION_PREFIX);

export const parseEncryptionKey = (base64Key: string, name = "TOKEN_ENCRYPTION_KEY") => {
  const key = Buffer.from(base64Key.trim(), "base64");
  if (key.length !== 32) {
    throw new Error(`${name} must be 32 bytes (base64 encoded).`);
  }
  return key;
};

export const encryptWithKey = (value: string, key: Buffer) => {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    ENCRYPTION_PREFIX.slice(0, -1),
    iv.toString("base64"),
    tag.toString("base64"),
    encrypted.toString("base64"),
  ].join(":");
};

/** Throws if the payload is malformed or was not encrypted with `key`. */
export const decryptWithKey = (value: string, key: Buffer) => {
  const parts = value.split(":");
  if (parts.length !== 5) {
    throw new Error("Invalid encrypted payload format.");
  }

  const [, , ivBase64, tagBase64, dataBase64] = parts;
  const iv = Buffer.from(ivBase64, "base64");
  const tag = Buffer.from(tagBase64, "base64");
  const data = Buffer.from(dataBase64, "base64");

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Invalid encrypted payload.");
  }

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString("utf8");
};
