/**
 * Server-side URL parameter capture for the funnel engine (Phase 0 section 6.5).
 *
 * This is the ONLY place that parses inbound marketing parameters. Everything
 * here is untrusted input:
 *
 * - Only allowlisted names are read. Any other name is recorded by name only
 *   (sanitized and capped); its value is never read, stored, or logged.
 * - Values are format- and length-checked. A failing value is dropped, never
 *   repaired, and its key is reported in `droppedKeys` with a reason.
 * - Unresolved Meta macros (`{{campaign.id}}`) are dropped as such.
 * - Capture never throws and never fails the request. Bad or missing input
 *   yields the default funnel.
 * - Nothing here is a trust claim. The result may feed presentation copy, lead
 *   attribution, and analytics only. It must never reach branching, validation,
 *   consent, availability, or access decisions.
 * - Raw query strings and raw values are never logged by this module.
 */

export type AttributionIdFormat = "numeric" | "other";
export type AttributionDropReason = "unresolved_macro" | "invalid_format" | "duplicate_key";

export type FunnelAttribution = {
  capturedAt: string;
  landingPath: string;
  referrerHost?: string;
  fbclid?: string;
  fbc?: string;
  fbp?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  campaign_id?: string;
  adset_id?: string;
  ad_id?: string;
  idFormat?: { campaign_id?: AttributionIdFormat; adset_id?: AttributionIdFormat; ad_id?: AttributionIdFormat };
  placement?: string;
  site_source_name?: string;
  droppedKeys: Array<{ key: string; reason: AttributionDropReason }>;
  unrecognizedKeys: string[];
};

export type RawQuery = Record<string, string | string[] | undefined>;

export type AttributionCaptureInput = {
  query: RawQuery;
  cookies?: { fbc?: string; fbp?: string };
  landingPath?: string;
  referrer?: string;
  now: Date;
};

export const ATTRIBUTION_LIMITS = {
  maxKeysConsidered: 64,
  maxKeyNameLength: 64,
  maxUnrecognizedKeysRecorded: 20,
  maxDroppedKeysRecorded: 30,
  maxLandingPathLength: 200,
} as const;

const OPAQUE_CLICK_ID = /^[A-Za-z0-9._-]{1,512}$/;
const OPAQUE_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SHORT_TOKEN = /^[A-Za-z0-9._-]{1,64}$/;
const FB_COOKIE = /^fb\.\d{1,2}\.\d{10,16}\.[A-Za-z0-9_-]{1,256}$/;
const NUMERIC = /^\d+$/;
const UNSAFE_UTM_CHARS = /[<>]/;
const SAFE_KEY_NAME = /^[A-Za-z0-9_.\-[\]]{1,64}$/;
const SAFE_LANDING_PATH = /^\/[A-Za-z0-9/_.\-~%]*$/;
const UTM_MAX_LENGTH = 256;

type IdKey = "campaign_id" | "adset_id" | "ad_id";
type OpaqueKey = "fbclid" | IdKey | "placement" | "site_source_name";
type UtmKey = "utm_source" | "utm_medium" | "utm_campaign" | "utm_content" | "utm_term";

const OPAQUE_PATTERNS: Record<OpaqueKey, RegExp> = {
  fbclid: OPAQUE_CLICK_ID,
  campaign_id: OPAQUE_ID,
  adset_id: OPAQUE_ID,
  ad_id: OPAQUE_ID,
  placement: SHORT_TOKEN,
  site_source_name: SHORT_TOKEN,
};
const UTM_KEYS: readonly UtmKey[] = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
const ID_KEYS: readonly IdKey[] = ["campaign_id", "adset_id", "ad_id"];

const ALLOWED_NAMES: ReadonlySet<string> = new Set<string>([
  ...Object.keys(OPAQUE_PATTERNS),
  ...UTM_KEYS,
]);

export function hasUnresolvedMacro(value: string): boolean {
  return value.includes("{{") || value.includes("}}");
}

function sanitizeKeyName(name: string): string {
  return SAFE_KEY_NAME.test(name) ? name : "[invalid_name]";
}

function firstValue(raw: string | string[] | undefined): { value: string | undefined; duplicate: boolean } {
  if (Array.isArray(raw)) {
    return { value: typeof raw[0] === "string" ? raw[0] : undefined, duplicate: raw.length > 1 };
  }
  return { value: typeof raw === "string" ? raw : undefined, duplicate: false };
}

/** Landing path only. The query string is never stored. */
export function sanitizeLandingPath(input: string | undefined): string {
  if (typeof input !== "string") return "/";
  const pathOnly = input.split(/[?#]/, 1)[0] ?? "";
  if (pathOnly.length === 0 || pathOnly.length > ATTRIBUTION_LIMITS.maxLandingPathLength) return "/";
  return SAFE_LANDING_PATH.test(pathOnly) ? pathOnly : "/";
}

/** Referrer host only. A referrer is evidence, never an input to a decision. */
export function referrerHostOf(referrer: string | undefined): string | undefined {
  if (typeof referrer !== "string" || referrer.length === 0 || referrer.length > 2048) return undefined;
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    return host.length > 0 && host.length <= 253 && /^[a-z0-9.-]+$/.test(host) ? host : undefined;
  } catch {
    return undefined;
  }
}

function cleanUtm(raw: string): string | null {
  const stripped = raw.replace(/\p{C}/gu, "").trim();
  if (stripped.length === 0 || stripped.length > UTM_MAX_LENGTH) return null;
  if (raw.length > UTM_MAX_LENGTH * 4) return null;
  if (UNSAFE_UTM_CHARS.test(stripped)) return null;
  return stripped;
}

export function captureFunnelAttribution(input: AttributionCaptureInput): FunnelAttribution {
  const result: FunnelAttribution = {
    capturedAt: input.now.toISOString(),
    landingPath: sanitizeLandingPath(input.landingPath),
    droppedKeys: [],
    unrecognizedKeys: [],
  };
  const referrerHost = referrerHostOf(input.referrer);
  if (referrerHost) result.referrerHost = referrerHost;

  const drop = (key: string, reason: AttributionDropReason) => {
    if (result.droppedKeys.length >= ATTRIBUTION_LIMITS.maxDroppedKeysRecorded) return;
    result.droppedKeys.push({ key, reason });
  };
  const idFormat: NonNullable<FunnelAttribution["idFormat"]> = {};

  const entries = Object.entries(input.query ?? {}).slice(0, ATTRIBUTION_LIMITS.maxKeysConsidered);
  for (const [name, raw] of entries) {
    if (!ALLOWED_NAMES.has(name)) {
      const safe = sanitizeKeyName(name);
      if (
        result.unrecognizedKeys.length < ATTRIBUTION_LIMITS.maxUnrecognizedKeysRecorded &&
        !result.unrecognizedKeys.includes(safe)
      ) {
        result.unrecognizedKeys.push(safe);
      }
      continue;
    }

    const { value, duplicate } = firstValue(raw);
    if (duplicate) drop(name, "duplicate_key");
    if (value === undefined) continue;
    if (hasUnresolvedMacro(value)) {
      drop(name, "unresolved_macro");
      continue;
    }

    if ((UTM_KEYS as readonly string[]).includes(name)) {
      const cleaned = cleanUtm(value);
      if (cleaned === null) drop(name, "invalid_format");
      else result[name as UtmKey] = cleaned;
      continue;
    }

    const key = name as OpaqueKey;
    if (value.length > 4096 || !OPAQUE_PATTERNS[key].test(value)) {
      drop(name, "invalid_format");
      continue;
    }
    result[key] = value;
    if ((ID_KEYS as readonly string[]).includes(key)) {
      idFormat[key as IdKey] = NUMERIC.test(value) ? "numeric" : "other";
    }
  }

  const fbc = input.cookies?.fbc;
  if (typeof fbc === "string" && fbc.length <= 512) {
    if (FB_COOKIE.test(fbc)) result.fbc = fbc;
    else drop("_fbc", "invalid_format");
  }
  const fbp = input.cookies?.fbp;
  if (typeof fbp === "string" && fbp.length <= 512) {
    if (FB_COOKIE.test(fbp)) result.fbp = fbp;
    else drop("_fbp", "invalid_format");
  }

  if (Object.keys(idFormat).length > 0) result.idFormat = idFormat;
  return result;
}

const FINGERPRINT_KEYS = [
  "fbclid",
  "fbc",
  "fbp",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "campaign_id",
  "adset_id",
  "ad_id",
  "placement",
  "site_source_name",
] as const;

/** True when the capture carries at least one retained attribution value. */
export function hasRetainedAttribution(attribution: FunnelAttribution): boolean {
  return FINGERPRINT_KEYS.some((key) => attribution[key] !== undefined);
}

/** Order-stable comparison of retained values only (timestamps, path, and drops excluded). */
export function attributionFingerprint(attribution: FunnelAttribution): string {
  return JSON.stringify(FINGERPRINT_KEYS.map((key) => attribution[key] ?? null));
}

const FACEBOOK_SOURCES = new Set(["facebook", "fb", "meta", "instagram", "ig"]);

/** A label for lead attribution, not a trust claim. */
export function deriveSourcePlatform(attribution: FunnelAttribution): "facebook" | undefined {
  if (attribution.fbclid !== undefined) return "facebook";
  if (attribution.utm_source && FACEBOOK_SOURCES.has(attribution.utm_source.toLowerCase())) return "facebook";
  return undefined;
}

export function deepFreezeAttribution<T extends FunnelAttribution>(attribution: T): Readonly<T> {
  Object.freeze(attribution.droppedKeys);
  Object.freeze(attribution.unrecognizedKeys);
  if (attribution.idFormat) Object.freeze(attribution.idFormat);
  attribution.droppedKeys.forEach((entry) => Object.freeze(entry));
  return Object.freeze(attribution);
}
