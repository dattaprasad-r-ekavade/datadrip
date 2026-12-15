import { createHmac } from "crypto";
import { env } from "@/lib/env";
import {
  decryptWithKey,
  encryptWithKey,
  isEncrypted as isEncryptedPayload,
  parseEncryptionKey,
} from "@/lib/security/aes-gcm";

const getKey = () => parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY, "TOKEN_ENCRYPTION_KEY");

/**
 * Optional old key, set only during a key rotation (see scripts/rotate-encryption-key.ts).
 * Rows still encrypted with it stay readable until the rotation script re-encrypts them.
 */
const getPreviousKey = () =>
  env.TOKEN_ENCRYPTION_KEY_PREVIOUS
    ? parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY_PREVIOUS, "TOKEN_ENCRYPTION_KEY_PREVIOUS")
    : null;

export const isEncrypted = isEncryptedPayload;

export const encryptString = (value: string) => {
  if (!value || isEncrypted(value)) {
    return value;
  }
  return encryptWithKey(value, getKey());
};

export const decryptString = (value: string) => {
  if (!value || !isEncrypted(value)) {
    return value;
  }

  try {
    return decryptWithKey(value, getKey());
  } catch (error) {
    const previousKey = getPreviousKey();
    if (!previousKey) {
      throw error;
    }
    return decryptWithKey(value, previousKey);
  }
};

export const signState = (payload: string) => {
  const hmac = createHmac("sha256", env.OAUTH_STATE_SECRET);
  hmac.update(payload);
  return hmac.digest("base64url");
};
