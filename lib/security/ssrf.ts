import { isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
  "169.254.169.254",
  "0.0.0.0",
]);

export function isNonPublicIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved/broadcast
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const cleaned = ip.toLowerCase().split("%")[0];
  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  let work = cleaned;
  const lastColon = cleaned.lastIndexOf(":");
  if (lastColon !== -1 && cleaned.slice(lastColon + 1).includes(".")) {
    const ipv4Part = cleaned.slice(lastColon + 1);
    const octets = ipv4Part.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    work = `${cleaned.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = work.split("::");
  if (sides.length > 2) return null;

  const left = sides[0] ? sides[0].split(":").filter(Boolean) : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (sides.length === 1 && missing !== 0)) return null;

  const full = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (full.length !== 8) return null;

  const groups = full.map((g) => parseInt(g, 16));
  if (groups.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return groups;
}

export function isNonPublicIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return true;

  const isAllZeroPrefix = (count: number) => groups.slice(0, count).every((g) => g === 0);

  // :: (unspecified) or ::1 (loopback)
  if (isAllZeroPrefix(7) && (groups[7] === 0 || groups[7] === 1)) return true;

  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
  if (isAllZeroPrefix(5) && (groups[5] === 0xffff || groups[5] === 0)) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isNonPublicIpv4(`${a}.${b}.${c}.${d}`);
  }

  // NAT64 64:ff9b::/96
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isNonPublicIpv4(`${a}.${b}.${c}.${d}`);
  }

  // Link-local fe80::/10 (0xfe80 - 0xfebf)
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // Unique local fc00::/7 (0xfc00 - 0xfdff)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return true;
  // Documentation 2001:db8::/32
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

  return false;
}

export function isNonPublicIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isNonPublicIpv4(address);
  if (family === 6) return isNonPublicIpv6(address);
  return true;
}

export function assertSafePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL scheme "${parsed.protocol}"; only http/https allowed`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error(`Blocked internal/private host: ${host}`);
  }

  const ipType = isIP(host);
  if (ipType !== 0 && isNonPublicIp(host)) {
    throw new Error(`Blocked non-public IP address: ${host}`);
  }

  return parsed;
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultDnsLookup: DnsLookupFn = (hostname) => dnsLookup(hostname, { all: true });

export async function assertSafeResolvedPublicUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultDnsLookup
): Promise<URL> {
  const parsed = assertSafePublicUrl(rawUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");

  if (isIP(host) !== 0) {
    if (isNonPublicIp(host)) {
      throw new Error(`Blocked non-public IP address: ${host}`);
    }
    return parsed;
  }

  const resolved = await lookupFn(host);
  if (!resolved || resolved.length === 0) {
    throw new Error(`DNS resolution returned no records for ${host}`);
  }

  for (const record of resolved) {
    if (isNonPublicIp(record.address)) {
      throw new Error(`Blocked DNS resolution to non-public address (${record.address}) for ${host}`);
    }
  }

  return parsed;
}

export async function readResponseTextBounded(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Response exceeded maximum allowed size of ${maxBytes} bytes`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Response body exceeded size limit");
        throw new Error(`Response exceeded maximum allowed size of ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

export async function safeFetchPublicPage(
  rawUrl: string,
  options?: {
    timeoutMs?: number;
    maxBytes?: number;
    fetchFn?: typeof fetch;
    lookupFn?: DnsLookupFn;
  }
): Promise<{ url: string; title: string; snippet: string; retrievedAt: Date }> {
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const maxBytes = options?.maxBytes ?? 250_000;

  let parsed: URL;
  let rawText: string;

  if (options?.fetchFn) {
    // Unit-test mock path (still runs static + optional DNS validation)
    parsed = options.lookupFn
      ? await assertSafeResolvedPublicUrl(rawUrl, options.lookupFn)
      : assertSafePublicUrl(rawUrl);

    const response = await options.fetchFn(parsed.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { "User-Agent": "SuperAdvertsResearchBot/1.0 (+https://superadverts.in)" },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Redirect without Location header for ${parsed.toString()}`);
      }
      const nextUrl = new URL(location, parsed).toString();
      assertSafePublicUrl(nextUrl);
      throw new Error(`Redirects are disabled for safety; submit canonical URL: ${nextUrl}`);
    }

    if (!response.ok) {
      throw new Error(`Failed to fetch source (${response.status}): ${parsed.toString()}`);
    }

    rawText = await readResponseTextBounded(response, maxBytes);
  } else {
    // H6: Production path routes through pinned-IP outbound transport (single validated DNS resolution)
    parsed = assertSafePublicUrl(rawUrl);
    const { executePinnedOutboundRequest } = await import("@/lib/security/outbound-http");
    const response = await executePinnedOutboundRequest(parsed.toString(), {
      method: "GET",
      headers: { "User-Agent": "SuperAdvertsResearchBot/1.0 (+https://superadverts.in)" },
      timeoutMs,
      maxBytes,
      lookupFn: options?.lookupFn,
    });

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Failed to fetch source (${response.status}): ${parsed.toString()}`);
    }
    rawText = response.body;
  }
  const titleMatch = rawText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const metaDescMatch = rawText.match(
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i
  );

  const strippedText = rawText
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const title = (titleMatch?.[1] ?? parsed.hostname).replace(/\s+/g, " ").trim().slice(0, 180);
  const snippet = (metaDescMatch?.[1] ?? strippedText).replace(/\s+/g, " ").trim().slice(0, 420);

  return {
    url: parsed.toString(),
    title: title || parsed.hostname,
    snippet: snippet || "No extractable public text content.",
    retrievedAt: new Date(),
  };
}
