export type ProviderErrorKind =
  | "AUTH_REQUIRED"
  | "ACCESS_DENIED"
  | "RATE_LIMITED"
  | "TRANSIENT"
  | "BAD_REQUEST";

export class ProviderApiError extends Error {
  readonly status: number;
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;

  constructor(message: string, status: number, kind?: ProviderErrorKind) {
    super(sanitizeProviderDiagnostic(message));
    this.name = "ProviderApiError";
    this.status = status;
    this.kind = kind ?? classifyHttpStatus(status);
    this.retryable = this.kind === "RATE_LIMITED" || this.kind === "TRANSIENT";
  }
}

export function classifyHttpStatus(status: number): ProviderErrorKind {
  if (status === 401) return "AUTH_REQUIRED";
  if (status === 403) return "ACCESS_DENIED";
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500) return "TRANSIENT";
  return "BAD_REQUEST";
}

export function isRetryableError(error: unknown): boolean {
  if (error instanceof ProviderApiError) {
    return error.retryable;
  }
  if (error instanceof TypeError) {
    return true;
  }
  return false;
}

/**
 * Redacts embedded access tokens, refresh tokens, API keys, and raw URLs
 * from upstream error strings before persisting or surfacing them.
 */
export function sanitizeProviderDiagnostic(message: string, maxLength = 240): string {
  const redacted = message
    .replace(/access_token=[^&\s"']+/gi, "access_token=[REDACTED]")
    .replace(/refresh_token=[^&\s"']+/gi, "refresh_token=[REDACTED]")
    .replace(/client_secret=[^&\s"']+/gi, "client_secret=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength - 3)}...` : redacted;
}
