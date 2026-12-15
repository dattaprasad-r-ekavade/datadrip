import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decryptString, isEncrypted } from "@/lib/security/encryption";
import { ProviderApiError } from "@/lib/integrations/errors";
import {
  listAccessibleGoogleAccounts,
  refreshGoogleToken,
  type DiscoveredGoogleAccount,
} from "@/lib/integrations/google-ads";
import {
  inspectMetaToken,
  listAccessibleMetaAccounts,
  type DiscoveredMetaAccount,
} from "@/lib/integrations/meta";

const REFRESH_BUFFER_MS = 5 * 60 * 1000;

const refreshLocks = new Map<string, Promise<string>>();

const ensurePlain = (value: string) => (isEncrypted(value) ? decryptString(value) : value);

export const SAFE_AUTH_SELECT = {
  id: true,
  agencyId: true,
  provider: true,
  providerSubject: true,
  authorizedByUserId: true,
  grantedScopes: true,
  accessTokenExpiresAt: true,
  dataAccessExpiresAt: true,
  status: true,
  lastValidatedAt: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const SAFE_LINK_SELECT = {
  id: true,
  agencyId: true,
  clientId: true,
  authorizationId: true,
  provider: true,
  externalAccountId: true,
  loginCustomerId: true,
  accountName: true,
  currency: true,
  timezone: true,
  status: true,
  lastSyncAt: true,
  lastSyncStatus: true,
  lastSyncError: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type DiscoverableAccount =
  | (DiscoveredGoogleAccount & { provider: "GOOGLE" })
  | (DiscoveredMetaAccount & { provider: "META"; loginCustomerId: null; isManager: false });

export class ProviderAuthService {
  static async listAgencyAuthorizations(agencyId: string) {
    return prisma.providerAuthorization.findMany({
      where: { agencyId },
      select: {
        ...SAFE_AUTH_SELECT,
        links: { select: SAFE_LINK_SELECT },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  /**
   * Ensures a Google authorization has a valid non-expired access token.
   * Uses a per-authorization concurrency lock so simultaneous syncs trigger only one refresh.
   */
  static async ensureValidGoogleToken(
    authorizationId: string,
    options?: { forceRefresh?: boolean }
  ): Promise<string> {
    const existingLock = refreshLocks.get(authorizationId);
    if (existingLock) {
      return existingLock;
    }

    const work = (async () => {
      const auth = await prisma.providerAuthorization.findUnique({
        where: { id: authorizationId },
      });

      if (!auth || auth.provider !== "GOOGLE") {
        throw new ProviderApiError("Google authorization not found", 404, "AUTH_REQUIRED");
      }

      const plainAccess = ensurePlain(auth.accessToken);
      const isExpiring =
        !auth.accessTokenExpiresAt ||
        auth.accessTokenExpiresAt.getTime() <= Date.now() + REFRESH_BUFFER_MS;

      if (!options?.forceRefresh && !isExpiring && auth.status === "ACTIVE") {
        return plainAccess;
      }

      if (!auth.refreshToken) {
        await this.markAuthorizationReconnectRequired(
          auth.id,
          "Missing refresh token; reconnect required"
        );
        throw new ProviderApiError("Reconnect required: missing refresh token", 401, "AUTH_REQUIRED");
      }

      try {
        const plainRefresh = ensurePlain(auth.refreshToken);
        const refreshed = await refreshGoogleToken(plainRefresh);
        const newExpiry = new Date(Date.now() + refreshed.expires_in * 1000);

        await prisma.providerAuthorization.update({
          where: { id: auth.id },
          data: {
            accessToken: refreshed.access_token,
            ...(refreshed.refresh_token ? { refreshToken: refreshed.refresh_token } : {}),
            accessTokenExpiresAt: newExpiry,
            status: "ACTIVE",
            lastValidatedAt: new Date(),
            lastError: null,
          },
        });

        return refreshed.access_token;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Google token refresh failed";
        if (error instanceof ProviderApiError && error.kind === "AUTH_REQUIRED") {
          await this.markAuthorizationReconnectRequired(auth.id, message);
        }
        throw error;
      }
    })();

    refreshLocks.set(authorizationId, work);
    try {
      return await work;
    } finally {
      refreshLocks.delete(authorizationId);
    }
  }

  /**
   * Same per-account concurrency lock for legacy GoogleAccount rows.
   */
  static async ensureValidLegacyGoogleAccountToken(
    googleAccountId: string,
    options?: { forceRefresh?: boolean }
  ): Promise<string> {
    const lockKey = `legacy-google:${googleAccountId}`;
    const existingLock = refreshLocks.get(lockKey);
    if (existingLock) {
      return existingLock;
    }

    const work = (async () => {
      const account = await prisma.googleAccount.findUnique({
        where: { id: googleAccountId },
      });

      if (!account) {
        throw new ProviderApiError("Google account not found", 404, "AUTH_REQUIRED");
      }

      const plainAccess = ensurePlain(account.accessToken);
      const isExpiring = account.tokenExpiry.getTime() <= Date.now() + REFRESH_BUFFER_MS;

      if (!options?.forceRefresh && !isExpiring) {
        return plainAccess;
      }

      if (!account.refreshToken) {
        await prisma.googleAccount.update({
          where: { id: account.id },
          data: {
            lastSyncStatus: "RECONNECT_REQUIRED",
            lastSyncError: "Missing refresh token; reconnect required",
          },
        });
        throw new ProviderApiError("Reconnect required: missing refresh token", 401, "AUTH_REQUIRED");
      }

      try {
        const plainRefresh = ensurePlain(account.refreshToken);
        const refreshed = await refreshGoogleToken(plainRefresh);
        const newExpiry = new Date(Date.now() + refreshed.expires_in * 1000);

        await prisma.googleAccount.update({
          where: { id: account.id },
          data: {
            accessToken: refreshed.access_token,
            ...(refreshed.refresh_token ? { refreshToken: refreshed.refresh_token } : {}),
            tokenExpiry: newExpiry,
          },
        });

        return refreshed.access_token;
      } catch (error) {
        if (error instanceof ProviderApiError && error.kind === "AUTH_REQUIRED") {
          await prisma.googleAccount.update({
            where: { id: account.id },
            data: {
              lastSyncStatus: "RECONNECT_REQUIRED",
              lastSyncError: error.message.slice(0, 500),
            },
          });
        }
        throw error;
      }
    })();

    refreshLocks.set(lockKey, work);
    try {
      return await work;
    } finally {
      refreshLocks.delete(lockKey);
    }
  }

  static async inspectAndUpdateMetaAuthorization(authorizationId: string) {
    const auth = await prisma.providerAuthorization.findUnique({
      where: { id: authorizationId },
    });
    if (!auth || auth.provider !== "META") {
      throw new ProviderApiError("Meta authorization not found", 404, "AUTH_REQUIRED");
    }

    const plainAccess = ensurePlain(auth.accessToken);
    const inspection = await inspectMetaToken(plainAccess);
    const now = new Date();
    const isExpired =
      !inspection.isValid ||
      Boolean(inspection.expiresAt && inspection.expiresAt <= now) ||
      Boolean(inspection.dataAccessExpiresAt && inspection.dataAccessExpiresAt <= now);

    await prisma.providerAuthorization.update({
      where: { id: auth.id },
      data: {
        providerSubject: inspection.userId ?? auth.providerSubject,
        grantedScopes: inspection.scopes.length > 0 ? inspection.scopes.join(",") : auth.grantedScopes,
        accessTokenExpiresAt: inspection.expiresAt,
        dataAccessExpiresAt: inspection.dataAccessExpiresAt,
        status: isExpired ? "RECONNECT_REQUIRED" : "ACTIVE",
        lastValidatedAt: now,
        lastError: isExpired ? "Meta token or data access expired; reconnect required" : null,
      },
    });

    if (isExpired) {
      await prisma.adAccountLink.updateMany({
        where: { authorizationId: auth.id },
        data: { status: "RECONNECT_REQUIRED" },
      });
    }

    return inspection;
  }

  static async markAuthorizationReconnectRequired(authorizationId: string, reason: string) {
    await prisma.$transaction([
      prisma.providerAuthorization.update({
        where: { id: authorizationId },
        data: {
          status: "RECONNECT_REQUIRED",
          lastError: reason.slice(0, 500),
        },
      }),
      prisma.adAccountLink.updateMany({
        where: { authorizationId },
        data: {
          status: "RECONNECT_REQUIRED",
          lastSyncStatus: "RECONNECT_REQUIRED",
          lastSyncError: reason.slice(0, 500),
        },
      }),
    ]);
  }

  static async listDiscoverableAccounts(
    agencyId: string,
    authorizationId: string
  ): Promise<DiscoverableAccount[]> {
    const auth = await prisma.providerAuthorization.findFirst({
      where: { id: authorizationId, agencyId },
    });

    if (!auth) {
      throw new ProviderApiError("Authorization not found for agency", 404, "ACCESS_DENIED");
    }

    if (auth.provider === "GOOGLE") {
      const token = await this.ensureValidGoogleToken(auth.id);
      const accounts = await listAccessibleGoogleAccounts(token);
      return accounts.map((acc) => ({ ...acc, provider: "GOOGLE" as const }));
    }

    const token = ensurePlain(auth.accessToken);
    const accounts = await listAccessibleMetaAccounts(token);
    return accounts.map((acc) => ({
      ...acc,
      provider: "META" as const,
      loginCustomerId: null,
      isManager: false as const,
    }));
  }

  /**
   * Links a client to a provider account ONLY after verifying server-side that
   * the agency's authorization actually has access to externalAccountId.
   */
  static async linkAdAccountToClient(input: {
    agencyId: string;
    clientId: string;
    authorizationId: string;
    externalAccountId: string;
    loginCustomerId?: string | null;
  }) {
    const [client, auth] = await Promise.all([
      prisma.client.findFirst({
        where: { id: input.clientId, agencyId: input.agencyId },
        select: { id: true, agencyId: true },
      }),
      prisma.providerAuthorization.findFirst({
        where: { id: input.authorizationId, agencyId: input.agencyId },
      }),
    ]);

    if (!client) {
      throw new ProviderApiError("Client not found in agency", 404, "ACCESS_DENIED");
    }
    if (!auth) {
      throw new ProviderApiError("Authorization not found in agency", 404, "ACCESS_DENIED");
    }

    const discoverable = await this.listDiscoverableAccounts(input.agencyId, auth.id);
    const normalizedId = input.externalAccountId.replace(/^act_/, "").replace(/-/g, "");
    const matched = discoverable.find(
      (acc) => acc.externalAccountId.replace(/^act_/, "").replace(/-/g, "") === normalizedId
    );

    if (!matched) {
      throw new ProviderApiError(
        `Account ${input.externalAccountId} is not accessible under this authorization`,
        403,
        "ACCESS_DENIED"
      );
    }

    return prisma.adAccountLink.upsert({
      where: {
        clientId_provider_externalAccountId: {
          clientId: client.id,
          provider: auth.provider as Platform,
          externalAccountId: matched.externalAccountId,
        },
      },
      update: {
        authorizationId: auth.id,
        loginCustomerId: input.loginCustomerId ?? matched.loginCustomerId,
        accountName: matched.accountName,
        currency: matched.currency,
        timezone: matched.timezone,
        status: "CONNECTED",
        lastSyncError: null,
      },
      create: {
        agencyId: input.agencyId,
        clientId: client.id,
        authorizationId: auth.id,
        provider: auth.provider as Platform,
        externalAccountId: matched.externalAccountId,
        loginCustomerId: input.loginCustomerId ?? matched.loginCustomerId,
        accountName: matched.accountName,
        currency: matched.currency,
        timezone: matched.timezone,
        status: "CONNECTED",
      },
      select: SAFE_LINK_SELECT,
    });
  }

  /**
   * Detaches a single client's account link without revoking the shared staff authorization.
   */
  static async disconnectClientLink(agencyId: string, linkId: string) {
    const deleted = await prisma.adAccountLink.deleteMany({
      where: { id: linkId, agencyId },
    });
    return deleted.count > 0;
  }

  /**
   * Disconnects an entire agency provider authorization, clears stored credentials,
   * and detaches all linked clients.
   */
  static async disconnectAuthorization(agencyId: string, authorizationId: string) {
    const existing = await prisma.providerAuthorization.findFirst({
      where: { id: authorizationId, agencyId },
      select: { id: true, provider: true },
    });
    if (!existing) {
      return null;
    }

    await prisma.providerAuthorization.delete({
      where: { id: existing.id },
    });

    return {
      disconnected: true,
      provider: existing.provider,
      revocationNote:
        existing.provider === "GOOGLE"
          ? "Stored credentials and all linked client accounts were removed. If you also revoke access in Google Account settings, note that Google revocation invalidates all grants for this user and app."
          : "Stored Meta credentials and all linked client accounts were removed.",
    };
  }
}
