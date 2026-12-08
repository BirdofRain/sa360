/**
 * External heartbeat contracts (Better Stack). Preparation only: nothing here
 * sends a request. The publisher in the worker is default off, and no heartbeat
 * is published from tests or CI.
 *
 * A heartbeat means "the thing it names is working", not "the process that
 * sends it is running". Each contract states the evidence that must hold
 * before a ping is allowed, so a drain that is stalled, failing or skipped
 * never pings and Better Stack alerts on the missing heartbeat.
 */

export const BETTERSTACK_HEARTBEATS_FLAG = "SA360_BETTERSTACK_HEARTBEATS_ENABLED";

export type HeartbeatId = "worker_process" | "ghl_drain" | "sheets_drain" | "snapshot_generation";

export type HeartbeatContract = {
  id: HeartbeatId;
  label: string;
  /** Secret environment variable holding the full heartbeat URL. Never logged or serialized. */
  urlEnv: string;
  /** Component that sends the ping. */
  sender: "worker" | "api";
  /** Expected interval between pings, seconds. Also the Better Stack "period". */
  cadenceSeconds: number;
  /** Better Stack "grace period": how long to wait past the period before alerting, seconds. */
  graceSeconds: number;
  /** The condition under which a ping may be sent, in words. */
  sendWhen: string;
  /** What the monitor is paused for when the feature behind it is intentionally off. */
  pausedWhen: string;
};

export const HEARTBEAT_CONTRACTS: readonly HeartbeatContract[] = Object.freeze([
  {
    id: "worker_process",
    label: "Worker process",
    urlEnv: "BETTERSTACK_HEARTBEAT_URL_WORKER",
    sender: "worker",
    cadenceSeconds: 60,
    graceSeconds: 180,
    sendWhen:
      "The worker's own instrumentation heartbeat was written successfully within the last three 30 second intervals.",
    pausedWhen: "SA360_OPS_WORKER_INSTRUMENTATION_ENABLED is off (no evidence exists to base a ping on).",
  },
  {
    id: "ghl_drain",
    label: "GHL association drain",
    urlEnv: "BETTERSTACK_HEARTBEAT_URL_GHL_DRAIN",
    sender: "worker",
    cadenceSeconds: 60,
    graceSeconds: 300,
    sendWhen: "The last drain attempt completed with liveness healthy_active or healthy_idle.",
    pausedWhen: "SA360_GHL_ONGOING_DELIVERY_ENABLED is off.",
  },
  {
    id: "sheets_drain",
    label: "Company Sheets drain",
    urlEnv: "BETTERSTACK_HEARTBEAT_URL_SHEETS_DRAIN",
    sender: "worker",
    cadenceSeconds: 60,
    graceSeconds: 300,
    sendWhen: "The last drain attempt completed with liveness healthy_active or healthy_idle.",
    pausedWhen: "SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED is off.",
  },
  {
    id: "snapshot_generation",
    label: "Health snapshot generation",
    urlEnv: "BETTERSTACK_HEARTBEAT_URL_SNAPSHOT",
    sender: "api",
    cadenceSeconds: 300,
    graceSeconds: 900,
    sendWhen: "A collection finished with outcome success and a non-partial snapshot was stored.",
    pausedWhen: "SA360_OPS_HEALTH_SNAPSHOT_ENABLED is off.",
  },
]);

export type HeartbeatPublishEvidence =
  | { id: "worker_process"; lastInstrumentationBeatAt: string | null }
  | { id: "ghl_drain" | "sheets_drain"; enabled: boolean; liveness: string | null }
  | { id: "snapshot_generation"; outcome: "success" | "partial" | "failed" | "skipped_overlap" | "disabled" };

export type HeartbeatDecision = { send: boolean; reason: string };

const WORKER_BEAT_MAX_AGE_MS = 3 * 30_000;

export function evaluateHeartbeatSend(evidence: HeartbeatPublishEvidence, nowMs: number): HeartbeatDecision {
  switch (evidence.id) {
    case "worker_process": {
      if (!evidence.lastInstrumentationBeatAt) return { send: false, reason: "no_instrumentation_heartbeat" };
      const beat = Date.parse(evidence.lastInstrumentationBeatAt);
      if (!Number.isFinite(beat)) return { send: false, reason: "instrumentation_heartbeat_unreadable" };
      return nowMs - beat <= WORKER_BEAT_MAX_AGE_MS
        ? { send: true, reason: "instrumentation_heartbeat_fresh" }
        : { send: false, reason: "instrumentation_heartbeat_stale" };
    }
    case "ghl_drain":
    case "sheets_drain": {
      if (!evidence.enabled) return { send: false, reason: "feature_disabled" };
      if (evidence.liveness === "healthy_active" || evidence.liveness === "healthy_idle") {
        return { send: true, reason: `drain_${evidence.liveness}` };
      }
      return { send: false, reason: `drain_${evidence.liveness ?? "unobserved"}` };
    }
    case "snapshot_generation":
      return evidence.outcome === "success"
        ? { send: true, reason: "snapshot_collected" }
        : { send: false, reason: `collection_${evidence.outcome}` };
  }
}

const ALLOWED_HEARTBEAT_HOSTS = ["uptime.betterstack.com", "betteruptime.com"];

/** A heartbeat URL must be https on a Better Stack host. Anything else is refused, not sent. */
export function isAllowedHeartbeatUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password) return false;
    return ALLOWED_HEARTBEAT_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}
