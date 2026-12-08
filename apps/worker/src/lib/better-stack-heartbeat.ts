import {
  BETTERSTACK_HEARTBEATS_FLAG,
  HEARTBEAT_CONTRACTS,
  evaluateHeartbeatSend,
  isAllowedHeartbeatUrl,
  type HeartbeatPublishEvidence,
} from "@sa360/shared";

import { logger } from "./logger.js";

/**
 * Better Stack heartbeat publisher. PREPARATION ONLY: nothing in the worker
 * calls this yet, and it does nothing unless SA360_BETTERSTACK_HEARTBEATS_ENABLED
 * is exactly "true". The heartbeat URL is a secret: it is read from the
 * environment at send time, never logged, never returned.
 *
 * The transport is injected so tests and CI never send a request.
 */
export type HeartbeatTransport = (url: string, timeoutMs: number) => Promise<{ status: number }>;

export type PublishOutcome =
  | { outcome: "disabled" }
  | { outcome: "not_configured" }
  | { outcome: "url_refused" }
  | { outcome: "withheld"; reason: string }
  | { outcome: "sent" }
  | { outcome: "failed"; code: string };

const SEND_TIMEOUT_MS = 5_000;

export const fetchHeartbeatTransport: HeartbeatTransport = async (url, timeoutMs) => {
  const response = await fetch(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  return { status: response.status };
};

export function createHeartbeatPublisher(options: {
  transport: HeartbeatTransport;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  return {
    async publish(evidence: HeartbeatPublishEvidence): Promise<PublishOutcome> {
      if (env[BETTERSTACK_HEARTBEATS_FLAG] !== "true") return { outcome: "disabled" };
      const contract = HEARTBEAT_CONTRACTS.find((item) => item.id === evidence.id);
      if (!contract) return { outcome: "not_configured" };
      const decision = evaluateHeartbeatSend(evidence, now());
      if (!decision.send) {
        logger.info("betterstack_heartbeat.withheld", { heartbeat: evidence.id, reason: decision.reason });
        return { outcome: "withheld", reason: decision.reason };
      }
      const url = env[contract.urlEnv]?.trim();
      if (!url) return { outcome: "not_configured" };
      if (!isAllowedHeartbeatUrl(url)) {
        logger.error("betterstack_heartbeat.url_refused", { heartbeat: evidence.id });
        return { outcome: "url_refused" };
      }
      try {
        const response = await options.transport(url, SEND_TIMEOUT_MS);
        if (response.status >= 200 && response.status < 300) return { outcome: "sent" };
        logger.warn("betterstack_heartbeat.failed", { heartbeat: evidence.id, status: response.status });
        return { outcome: "failed", code: `http_${response.status}` };
      } catch (err) {
        const code = err instanceof Error && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name.toLowerCase() : "request_failed";
        logger.warn("betterstack_heartbeat.failed", { heartbeat: evidence.id, code });
        return { outcome: "failed", code };
      }
    },
  };
}
