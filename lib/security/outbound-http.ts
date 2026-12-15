import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  assertSafePublicUrl,
  isNonPublicIp,
  type DnsLookupFn,
} from "@/lib/security/ssrf";

const defaultDnsLookup: DnsLookupFn = (hostname) => dnsLookup(hostname, { all: true });

const DISALLOWED_USER_HEADERS = new Set([
  "host",
  "connection",
  "transfer-encoding",
  "content-length",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "upgrade",
  "cookie",
  "x-forwarded-for",
  "x-forwarded-host",
]);

export interface OutboundRequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /**
   * Production default is strictly HTTPS (`allowHttpForTests` is only for localhost mock tests).
   */
  allowHttpForTests?: boolean;
  /**
   * Optional custom ports allowlist (defaults to 443; in tests may include ephemeral mock server port).
   */
  allowedPorts?: number[];
  lookupFn?: DnsLookupFn;
}

export interface OutboundResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  resolvedIp: string;
}

export function sanitizeUserOutboundHeaders(
  headers: Record<string, string> | undefined
): Record<string, string> {
  if (!headers) return {};
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const trimmedKey = key.trim();
    const lower = trimmedKey.toLowerCase();
    if (!trimmedKey || DISALLOWED_USER_HEADERS.has(lower)) {
      continue;
    }
    if (/[\r\n]/.test(trimmedKey) || /[\r\n]/.test(value)) {
      throw new Error(`Invalid header characters in "${trimmedKey}"`);
    }
    clean[trimmedKey] = value;
  }
  return clean;
}

/**
 * Validates destination URL, resolves DNS ONCE, verifies every resolved IP is public,
 * and binds the actual TCP/TLS socket to the validated IP (preventing DNS-rebinding TOCTOU)
 * while preserving hostname-based TLS SNI & certificate verification.
 * Redirects are disabled and decompressed response bytes are strictly bounded.
 */
export async function executePinnedOutboundRequest(
  rawUrl: string,
  options?: OutboundRequestOptions
): Promise<OutboundResponse> {
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const maxBytes = options?.maxBytes ?? 250_000;
  const allowHttpForTests = Boolean(options?.allowHttpForTests);

  let parsed: URL;
  if (allowHttpForTests) {
    parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`Unsupported URL scheme "${parsed.protocol}"`);
    }
    if (parsed.username || parsed.password) {
      throw new Error("URLs with embedded credentials are not allowed");
    }
  } else {
    parsed = assertSafePublicUrl(rawUrl);
    if (parsed.protocol !== "https:") {
      throw new Error("Outbound connectors require HTTPS URLs");
    }
  }

  const effectivePort = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === "https:"
      ? 443
      : 80;
  const allowedPorts = options?.allowedPorts ?? (allowHttpForTests ? [80, 443, effectivePort] : [443]);
  if (!allowedPorts.includes(effectivePort)) {
    throw new Error(`Port ${effectivePort} is not permitted for outbound connections`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  let pinnedIp = hostname;
  let pinnedFamily: 4 | 6 = isIP(hostname) === 6 ? 6 : 4;

  if (!allowHttpForTests) {
    if (isIP(hostname) !== 0) {
      if (isNonPublicIp(hostname)) {
        throw new Error(`Blocked non-public IP address: ${hostname}`);
      }
      pinnedIp = hostname;
      pinnedFamily = isIP(hostname) === 6 ? 6 : 4;
    } else {
      const lookupFn = options?.lookupFn ?? defaultDnsLookup;
      const records = await Promise.race([
        lookupFn(hostname),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`DNS lookup timed out for ${hostname}`)), timeoutMs)
        ),
      ]);
      if (!records || records.length === 0) {
        throw new Error(`DNS resolution returned no records for ${hostname}`);
      }
      for (const rec of records) {
        if (isNonPublicIp(rec.address)) {
          throw new Error(
            `Blocked DNS resolution to non-public address (${rec.address}) for ${hostname}`
          );
        }
      }
      pinnedIp = records[0].address;
      pinnedFamily = records[0].family === 6 ? 6 : 4;
    }
  } else if (isIP(hostname) === 0) {
    const records = await (options?.lookupFn ?? defaultDnsLookup)(hostname);
    if (!records || records.length === 0) {
      throw new Error(`DNS resolution returned no records for ${hostname}`);
    }
    pinnedIp = records[0].address;
    pinnedFamily = records[0].family === 6 ? 6 : 4;
  }

  const safeHeaders = sanitizeUserOutboundHeaders(options?.headers);
  const bodyBuffer = options?.body !== undefined ? Buffer.from(options.body, "utf8") : undefined;
  const requestHeaders: Record<string, string> = {
    "User-Agent": "SuperAdvertsMCPClient/1.0 (+https://superadverts.in)",
    "Accept-Encoding": "gzip, deflate, identity",
    ...safeHeaders,
  };
  if (bodyBuffer) {
    requestHeaders["Content-Length"] = String(bodyBuffer.byteLength);
  }

  const pinnedLookup = (
    _host: string,
    optsOrCb: unknown,
    maybeCb?: (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void
  ) => {
    const cb = typeof optsOrCb === "function" ? (optsOrCb as typeof maybeCb) : maybeCb;
    const allRequested =
      typeof optsOrCb === "object" && optsOrCb !== null && Boolean((optsOrCb as { all?: boolean }).all);
    if (!cb) return;
    if (allRequested) {
      cb(null, [{ address: pinnedIp, family: pinnedFamily }]);
    } else {
      cb(null, pinnedIp, pinnedFamily);
    }
  };

  return new Promise<OutboundResponse>((resolve, reject) => {
    let settled = false;
    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      req.destroy();
      reject(err);
    };

    const transport = parsed.protocol === "https:" ? https : http;
    const reqOptions: https.RequestOptions = {
      protocol: parsed.protocol,
      hostname,
      port: effectivePort,
      path: `${parsed.pathname}${parsed.search}`,
      method: options?.method ?? "POST",
      headers: requestHeaders,
      lookup: pinnedLookup as unknown as https.RequestOptions["lookup"],
      ...(parsed.protocol === "https:" ? { servername: hostname } : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const status = res.statusCode ?? 0;

      // Never auto-follow redirects
      if (status >= 300 && status < 400) {
        res.resume();
        finishError(new Error(`Redirects are disabled for outbound connections (HTTP ${status})`));
        return;
      }

      const flatHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (typeof v === "string") {
          flatHeaders[k.toLowerCase()] = v;
        } else if (Array.isArray(v)) {
          flatHeaders[k.toLowerCase()] = v.join(", ");
        }
      }

      const encoding = (flatHeaders["content-encoding"] ?? "").toLowerCase().trim();
      let stream: NodeJS.ReadableStream = res;
      if (encoding === "gzip") {
        stream = res.pipe(zlib.createGunzip());
      } else if (encoding === "deflate") {
        stream = res.pipe(zlib.createInflate());
      } else if (encoding === "br") {
        stream = res.pipe(zlib.createBrotliDecompress());
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      stream.on("data", (chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          res.destroy();
          finishError(new Error(`Outbound response exceeded maximum allowed size of ${maxBytes} bytes`));
          return;
        }
        chunks.push(chunk);
      });

      stream.on("error", (err) => {
        finishError(err instanceof Error ? err : new Error(String(err)));
      });

      stream.on("end", () => {
        if (settled) return;
        settled = true;
        clearTimeout(deadlineTimer);
        resolve({
          status,
          headers: flatHeaders,
          body: Buffer.concat(chunks).toString("utf8"),
          resolvedIp: pinnedIp,
        });
      });
    });

    const deadlineTimer = setTimeout(() => {
      finishError(new Error(`Outbound request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    req.on("error", (err) => {
      finishError(err instanceof Error ? err : new Error(String(err)));
    });

    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}
