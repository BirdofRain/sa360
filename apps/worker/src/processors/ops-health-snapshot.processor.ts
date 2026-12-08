import type { Job } from "bullmq";
import { OPS_HEALTH_COLLECT_PATH, OPS_HEALTH_SNAPSHOT_FLAG, OPS_HEALTH_SNAPSHOT_JOB } from "@sa360/shared";

import {
  CompanySheetsDrainTimeoutError,
  postCompanySheetsDrain,
  type CompanySheetsDrainRequest,
  type CompanySheetsDrainResponse,
} from "../lib/company-sheets-drain-http.js";
import { logger } from "../lib/logger.js";

const COLLECT_TIMEOUT_MS = 40_000;

export function opsHealthSnapshotEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[OPS_HEALTH_SNAPSHOT_FLAG] === "true";
}

export type OpsHealthSnapshotJobOptions = {
  timeoutMs?: number;
  postImpl?: (input: CompanySheetsDrainRequest) => Promise<CompanySheetsDrainResponse>;
  env?: NodeJS.ProcessEnv;
};

/**
 * Triggers one collection through the internal API route. The API owns the
 * lock, the budget and the cache write; a timeout here never triggers a second
 * request. Flag off returns before any HTTP.
 */
export async function processOpsHealthSnapshotJob(
  job: Job,
  options: OpsHealthSnapshotJobOptions = {}
): Promise<{ ok: true; skipped?: string; outcome?: string }> {
  const env = options.env ?? process.env;
  if (!opsHealthSnapshotEnabled(env)) {
    logger.info("ops_health_snapshot.skipped", { reason: "flag_off" });
    return { ok: true, skipped: "flag_off" };
  }
  if (job.name !== OPS_HEALTH_SNAPSHOT_JOB) throw new Error(`unexpected_job_name:${job.name}`);
  const adminKey = env.ADMIN_API_KEY?.trim();
  if (!adminKey) {
    logger.error("ops_health_snapshot.collect", { outcome: "config_error", reason: "admin_key_missing" });
    throw new Error("ops_health_snapshot_config_error:admin_key_missing");
  }
  const apiBase = env.SA360_API_INTERNAL_URL?.trim() || "http://127.0.0.1:3001";
  const post = options.postImpl ?? postCompanySheetsDrain;
  let res: CompanySheetsDrainResponse;
  try {
    res = await post({
      url: `${apiBase}${OPS_HEALTH_COLLECT_PATH}`,
      headers: { "content-type": "application/json", "x-sa360-admin-key": adminKey },
      body: "{}",
      timeoutMs: options.timeoutMs ?? COLLECT_TIMEOUT_MS,
    });
  } catch (err) {
    const timedOut =
      err instanceof CompanySheetsDrainTimeoutError ||
      (err instanceof Error && err.name === "CompanySheetsDrainTimeoutError");
    logger.error("ops_health_snapshot.collect", { outcome: timedOut ? "timeout" : "network_error" });
    throw err;
  }
  if (res.status < 200 || res.status >= 300) {
    logger.error("ops_health_snapshot.collect", { outcome: "http_error", statusCode: res.status });
    throw new Error(`ops_health_snapshot_http_error:${res.status}`);
  }
  let outcome: string | undefined;
  try {
    const parsed = JSON.parse(res.body) as { outcome?: unknown };
    outcome = typeof parsed.outcome === "string" ? parsed.outcome : undefined;
  } catch {
    outcome = undefined;
  }
  logger.info("ops_health_snapshot.collect", { outcome: outcome ?? "unknown" });
  if (outcome === "failed") throw new Error("ops_health_snapshot_collect_failed");
  return { ok: true, ...(outcome ? { outcome } : {}) };
}
