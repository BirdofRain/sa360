import "server-only";

import { isFunnelEngineEnabled } from "./funnel-hosts.ts";
import { engineConfigFromEnv, type EngineConfig } from "./funnel-engine-http.ts";

export * from "./funnel-engine-http.ts";

/**
 * Server-only access to the engine. The shared key and URL are read from
 * non-`NEXT_PUBLIC_` variables and never leave the server. Returns null when
 * the flag is off or the engine is not configured, so callers render a 404
 * or an unavailable page without attempting a request.
 */
export function readEngineConfig(): EngineConfig | null {
  if (!isFunnelEngineEnabled()) return null;
  return engineConfigFromEnv();
}
