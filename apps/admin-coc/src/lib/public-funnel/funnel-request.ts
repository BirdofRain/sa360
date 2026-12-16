import { normalizeRequestHost } from "../public-site/marketing-hosts.ts";

export const FUNNEL_SESSION_COOKIE = "sa360_funnel_sid";
export const FUNNEL_STARTED_MARKER = "fs";
export const DEFAULT_COOKIE_MAX_AGE_SECONDS = 72 * 3_600;

const MAX_QUERY_KEYS = 64;
const MAX_VALUE_LENGTH = 1_024;

export type HeaderReader = { get(name: string): string | null };

export function requestHost(headers: HeaderReader): string | null {
  return normalizeRequestHost(headers.get("x-forwarded-host"), headers.get("host"));
}

/** Forwarded client IP, taken only when it is a syntactically plausible address. */
export function forwardedIp(headers: HeaderReader): string | undefined {
  const first = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!first || first.length > 45) return undefined;
  return /^[0-9a-fA-F:.]+$/.test(first) ? first : undefined;
}

/**
 * A browser form post carries an Origin header. When present it must name the
 * request host. A missing Origin is allowed (no-JS clients, same-site Lax
 * cookies already block cross-site posts).
 */
export function isSameOriginPost(headers: HeaderReader): boolean {
  const origin = headers.get("origin");
  if (origin === null || origin === "") return true;
  if (origin === "null") return false;
  try {
    const originHost = normalizeRequestHost(null, new URL(origin).host);
    return originHost !== null && originHost === requestHost(headers);
  } catch {
    return false;
  }
}

export type QueryLike = Iterable<[string, string]>;

/** Bounded copy of the visitor's query, safe to forward as untrusted input. */
export function collectQuery(entries: QueryLike): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  let keys = 0;
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.slice(0, 128);
    if (!(key in out)) {
      if (keys >= MAX_QUERY_KEYS) continue;
      keys += 1;
    }
    const value = rawValue.slice(0, MAX_VALUE_LENGTH);
    const existing = out[key];
    if (existing === undefined) out[key] = value;
    else if (Array.isArray(existing)) {
      if (existing.length < 8) existing.push(value);
    } else out[key] = [existing, value];
  }
  return out;
}

/** True when the URL carries anything besides the post-start marker. */
export function hasTrackingQuery(searchKeys: Iterable<string>): boolean {
  for (const key of searchKeys) {
    if (key !== FUNNEL_STARTED_MARKER && key !== "notice") return true;
  }
  return false;
}

export function readCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export function isHttpsRequest(headers: HeaderReader, urlProtocol: string): boolean {
  const forwarded = headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  return forwarded === "https" || (!forwarded && urlProtocol === "https:");
}

const FUNNEL_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isValidFunnelSegment(segment: string): boolean {
  return FUNNEL_KEY_PATTERN.test(segment);
}

/** The only notices the page will render. Anything else in `?notice=` is ignored. */
export const FUNNEL_NOTICES = {
  rate_limited: "You are going a little fast. Please wait a moment and try again.",
  unavailable: "We could not reach the service just now. Please try again in a moment.",
} as const;

export type FunnelNoticeKey = keyof typeof FUNNEL_NOTICES;

export function parseNotice(value: string | undefined): FunnelNoticeKey | undefined {
  return value === "rate_limited" || value === "unavailable" ? value : undefined;
}
