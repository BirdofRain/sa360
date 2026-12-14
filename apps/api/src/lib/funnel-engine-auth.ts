import { createHash, timingSafeEqual } from "node:crypto";

import { readFunnelEngineKey } from "../services/funnel-engine/funnel-engine-env.js";

export const FUNNEL_KEY_HEADER = "x-sa360-funnel-key";

export type FunnelKeyCheck = "ok" | "unconfigured" | "invalid";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time check of the shared secret the Next.js renderer holds
 * server-side. Fail-closed: an unset or short server key is "unconfigured"
 * (HTTP 503), never a pass, and a missing header never equals a missing key.
 */
export function checkFunnelEngineKey(
  headerValue: string | string[] | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
): FunnelKeyCheck {
  const expected = readFunnelEngineKey(env);
  if (!expected) return "unconfigured";
  if (typeof headerValue !== "string" || headerValue.length === 0 || headerValue.length > 512) return "invalid";
  return timingSafeEqual(digest(headerValue), digest(expected)) ? "ok" : "invalid";
}
