import { prisma } from "@/lib/prisma";
import { decryptString, isEncrypted } from "@/lib/security/encryption";

export interface DecryptedMetaCredential {
  id: string;
  accountId: string;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiry: Date;
  conversionActionTypes: string | null;
  timezone: string | null;
  lastSyncAt: Date | null;
}

export interface DecryptedGoogleCredential {
  id: string;
  customerId: string;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiry: Date;
  timezone: string | null;
  lastSyncAt: Date | null;
}

export interface ClientSyncCredentials {
  clientId: string;
  agencyId: string;
  agencyTimezone: string;
  metaAccount: DecryptedMetaCredential | null;
  googleAccount: DecryptedGoogleCredential | null;
}

const ensureDecrypted = (value: string): string =>
  isEncrypted(value) ? decryptString(value) : value;

const ensureDecryptedNullable = (value: string | null): string | null =>
  value === null ? null : ensureDecrypted(value);

/**
 * Server-only credential loader. Never return its output directly from API routes.
 */
export class CredentialService {
  static async getClientSyncCredentials(clientId: string): Promise<ClientSyncCredentials | null> {
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      select: {
        id: true,
        agencyId: true,
        agency: { select: { timezone: true } },
      },
    });

    if (!client) {
      return null;
    }

    const [metaAccount, googleAccount] = await Promise.all([
      prisma.metaAccount.findUnique({
        where: { clientId },
        select: {
          id: true,
          accountId: true,
          accessToken: true,
          refreshToken: true,
          tokenExpiry: true,
          conversionActionTypes: true,
          timezone: true,
          lastSyncAt: true,
        },
      }),
      prisma.googleAccount.findUnique({
        where: { clientId },
        select: {
          id: true,
          customerId: true,
          accessToken: true,
          refreshToken: true,
          tokenExpiry: true,
          timezone: true,
          lastSyncAt: true,
        },
      }),
    ]);

    return {
      clientId: client.id,
      agencyId: client.agencyId,
      agencyTimezone: client.agency.timezone || "Asia/Kolkata",
      metaAccount: metaAccount
        ? {
            ...metaAccount,
            accessToken: ensureDecrypted(metaAccount.accessToken),
            refreshToken: ensureDecryptedNullable(metaAccount.refreshToken),
          }
        : null,
      googleAccount: googleAccount
        ? {
            ...googleAccount,
            accessToken: ensureDecrypted(googleAccount.accessToken),
            refreshToken: ensureDecryptedNullable(googleAccount.refreshToken),
          }
        : null,
    };
  }
}
