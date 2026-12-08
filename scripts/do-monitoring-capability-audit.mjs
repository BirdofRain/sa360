#!/usr/bin/env node
/**
 * Read-only DigitalOcean monitoring capability audit for SA360.
 *
 * Safety properties:
 * - Credential: `DIGITALOCEAN_MONITORING_TOKEN` from the environment only. No fallback to any
 *   other token variable, no argument form, never printed, never logged.
 * - Every request is an HTTP GET to api.digitalocean.com, with redirects refused. There is no
 *   write method anywhere in this file (a unit test pins that).
 * - App specs, deployments, database cluster objects and log streams are read into memory and
 *   projected through explicit allowlists. Raw specs, raw logs, connection strings, database
 *   users, environment values and log-stream URLs are never printed or written.
 * - Runtime logs are reduced to aggregate counts and discarded.
 * - Output is one JSON document on stdout. Redirect it yourself if you want to keep it.
 *
 *   DIGITALOCEAN_MONITORING_TOKEN=... node scripts/do-monitoring-capability-audit.mjs [--app-name sa360]
 */

import { fileURLToPath } from "node:url";

export const DO_API_ORIGIN = "https://api.digitalocean.com";
const REQUEST_TIMEOUT_MS = 20_000;
const LOG_READ_CAP_BYTES = 24_000_000;
const MAX_COMPONENTS = 12;
const MAX_APPS = 10;

/** Required scopes from the DigitalOcean API reference for each endpoint family. */
export const REQUIRED_PERMISSION = {
  apps: "app:read",
  deployments: "app:read",
  appAlerts: "app:read",
  logs: "app:read",
  bandwidth: "app:read",
  metrics: "monitoring:read",
  alertPolicies: "monitoring:read",
  uptime: "uptime:read",
  databases: "database:read",
  domains: "domain:read",
};

const SECRET_NAME = /(SECRET|TOKEN|KEY|PASSWORD|PASSWD|URL|DSN|CREDENTIAL|PRIVATE|CONNECTION|AUTH)/i;

/** Non-secret rollout flags whose declared boolean value may be reported. */
const FLAG_ALLOWLIST = new Set([
  "SA360_GHL_ONGOING_DELIVERY_ENABLED",
  "SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED",
  "SA360_DELIVERY_HEALTH_MONITOR_ENABLED",
  "SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED",
  "SA360_META_LEAD_ADS_INTAKE_ENABLED",
  "SA360_META_LEAD_ADS_GRAPH_FETCH_ENABLED",
  "SA360_META_LEAD_ADS_ROUTING_ENABLED",
  "SA360_SMS_NOTIFICATIONS_ENABLED",
  "SA360_OPS_WORKER_INSTRUMENTATION_ENABLED",
  "SA360_OPS_HEALTH_SNAPSHOT_ENABLED",
]);

function iso(date = new Date()) {
  return date.toISOString();
}

function safeCode(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_").slice(0, 64);
  return cleaned || null;
}

async function doGet(token, path, query = {}) {
  const url = new URL(path, DO_API_ORIGIN);
  if (url.origin !== DO_API_ORIGIN) throw new Error("origin_not_allowed");
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  const observedAt = iso();
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, observedAt, body };
  } catch (err) {
    return { status: 0, observedAt, body: null, error: safeCode(err instanceof Error ? err.name : "request_failed") };
  }
}

function denial(result) {
  if (result.status === 401) return "unauthorized_token_invalid_or_expired";
  if (result.status === 403) return "forbidden_missing_scope";
  if (result.status === 404) return "not_found";
  if (result.status === 429) return "rate_limited";
  if (result.status === 0) return result.error ?? "request_failed";
  if (result.status >= 500) return "do_server_error";
  return null;
}

export function projectEnvSummary(envs) {
  const list = Array.isArray(envs) ? envs : [];
  let secretType = 0;
  let generalType = 0;
  let credentialNamedPlaintext = 0;
  const flags = {};
  for (const env of list) {
    const key = typeof env?.key === "string" ? env.key : "";
    const type = env?.type === "SECRET" ? "SECRET" : "GENERAL";
    if (type === "SECRET") secretType += 1;
    else generalType += 1;
    if (type === "GENERAL" && SECRET_NAME.test(key)) credentialNamedPlaintext += 1;
    if (type === "GENERAL" && FLAG_ALLOWLIST.has(key) && !SECRET_NAME.test(key)) {
      const value = typeof env.value === "string" ? env.value.trim().toLowerCase() : "";
      flags[key] = value === "true" || value === "false" ? value : "non_boolean";
    }
  }
  return { total: list.length, secretType, generalType, credentialNamedPlaintext, declaredFlags: flags };
}

export function projectComponent(kind, component, appEnvs) {
  const health = component?.health_check;
  return {
    kind,
    name: typeof component?.name === "string" ? component.name : null,
    instanceSizeSlug: safeCode(component?.instance_size_slug),
    instanceCount: Number.isInteger(component?.instance_count) ? component.instance_count : null,
    healthCheck: health
      ? {
          httpPath: typeof health.http_path === "string" ? health.http_path : null,
          periodSeconds: Number.isInteger(health.period_seconds) ? health.period_seconds : null,
          failureThreshold: Number.isInteger(health.failure_threshold) ? health.failure_threshold : null,
        }
      : null,
    env: projectEnvSummary([...(appEnvs ?? []), ...(component?.envs ?? [])]),
  };
}

export function projectApp(app) {
  const spec = app?.spec ?? {};
  const appEnvs = spec.envs ?? [];
  const components = [
    ...(spec.services ?? []).map((c) => projectComponent("service", c, appEnvs)),
    ...(spec.workers ?? []).map((c) => projectComponent("worker", c, appEnvs)),
    ...(spec.jobs ?? []).map((c) => projectComponent("job", c, appEnvs)),
    ...(spec.static_sites ?? []).map((c) => projectComponent("static_site", c, appEnvs)),
  ].slice(0, MAX_COMPONENTS);
  return {
    id: typeof app?.id === "string" ? app.id : null,
    name: typeof spec.name === "string" ? spec.name : null,
    region: typeof spec.region === "string" ? spec.region : null,
    activeDeploymentId: typeof app?.active_deployment?.id === "string" ? app.active_deployment.id : null,
    inProgressDeploymentId: typeof app?.in_progress_deployment?.id === "string" ? app.in_progress_deployment.id : null,
    updatedAt: typeof app?.updated_at === "string" ? app.updated_at : null,
    domains: (spec.domains ?? []).slice(0, 8).map((d) => ({
      domain: typeof d?.domain === "string" ? d.domain : null,
      type: safeCode(d?.type),
    })),
    components,
  };
}

export function projectDeployment(deployment) {
  const comp = (list, kind) =>
    (list ?? []).map((c) => ({
      kind,
      name: typeof c?.name === "string" ? c.name : null,
      sourceCommitHash: typeof c?.source_commit_hash === "string" ? c.source_commit_hash.slice(0, 40) : null,
    }));
  return {
    id: typeof deployment?.id === "string" ? deployment.id : null,
    phase: safeCode(deployment?.phase),
    cause: typeof deployment?.cause === "string" ? deployment.cause.slice(0, 80) : null,
    createdAt: typeof deployment?.created_at === "string" ? deployment.created_at : null,
    updatedAt: typeof deployment?.updated_at === "string" ? deployment.updated_at : null,
    progress: {
      successSteps: Number.isInteger(deployment?.progress?.success_steps) ? deployment.progress.success_steps : null,
      errorSteps: Number.isInteger(deployment?.progress?.error_steps) ? deployment.progress.error_steps : null,
      totalSteps: Number.isInteger(deployment?.progress?.total_steps) ? deployment.progress.total_steps : null,
    },
    components: [
      ...comp(deployment?.services, "service"),
      ...comp(deployment?.workers, "worker"),
      ...comp(deployment?.jobs, "job"),
      ...comp(deployment?.static_sites, "static_site"),
    ].slice(0, MAX_COMPONENTS),
  };
}

export function summarizeSeries(body) {
  const result = body?.data?.result;
  if (!Array.isArray(result) || result.length === 0) return { series: 0, points: 0, latest: null, max: null, average: null, latestAt: null, increase: null };
  let points = 0;
  let max = null;
  let sum = 0;
  let latest = null;
  let latestTs = null;
  let increase = 0;
  for (const series of result.slice(0, 20)) {
    const values = Array.isArray(series?.values) ? series.values : [];
    let first = null;
    let last = null;
    for (const pair of values) {
      const ts = Number(pair?.[0]);
      const value = Number(pair?.[1]);
      if (!Number.isFinite(ts) || !Number.isFinite(value)) continue;
      points += 1;
      sum += value;
      if (max === null || value > max) max = value;
      if (latestTs === null || ts >= latestTs) {
        latestTs = ts;
        latest = value;
      }
      if (first === null) first = value;
      last = value;
    }
    if (first !== null && last !== null && last >= first) increase += last - first;
  }
  const round = (n) => (n === null ? null : Math.round(n * 100) / 100);
  return {
    series: result.length,
    points,
    latest: round(latest),
    max: round(max),
    average: points ? round(sum / points) : null,
    latestAt: latestTs === null ? null : new Date(latestTs * 1000).toISOString(),
    increase: round(increase),
  };
}

const LOG_PREFIX = /^\S+\s+(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s?/;

export function createLogAggregator(sinceMs, { worker = false } = {}) {
  const counts = {
    lines: 0,
    parsedJson: 0,
    error: 0,
    warn: 0,
    http2xx: 0,
    http4xx: 0,
    http5xx: 0,
    healthProbeRequests: 0,
    runtimeSamples: 0,
    sheetsDrainOk: 0,
    sheetsDrainNotOk: 0,
    ghlDrainLines: 0,
    oldestAt: null,
    newestAt: null,
    newestRuntimeSampleAt: null,
  };
  return {
    counts,
    addLine(line) {
      if (!line.trim()) return;
      const prefix = LOG_PREFIX.exec(line);
      const body = prefix ? line.slice(prefix[0].length) : line;
      let tsMs = prefix ? Date.parse(prefix[1]) : NaN;
      let record = null;
      if (body.startsWith("{")) {
        try {
          record = JSON.parse(body);
        } catch {
          record = null;
        }
      }
      if (record && !Number.isFinite(tsMs)) tsMs = Date.parse(record.ts ?? record.time ?? "");
      if (Number.isFinite(tsMs) && tsMs < sinceMs) return;
      counts.lines += 1;
      let stamp = null;
      if (Number.isFinite(tsMs)) {
        stamp = new Date(tsMs).toISOString();
        if (!counts.oldestAt || stamp < counts.oldestAt) counts.oldestAt = stamp;
        if (!counts.newestAt || stamp > counts.newestAt) counts.newestAt = stamp;
      }
      if (record) counts.parsedJson += 1;
      const level = String(record?.level ?? "").toLowerCase();
      if (level === "error" || /\[WORKER:ERROR\]/.test(body.slice(0, 40))) counts.error += 1;
      else if (level === "warn" || /\[WORKER:WARN\]/.test(body.slice(0, 40))) counts.warn += 1;
      const status = Number(record?.statusCode ?? record?.res?.statusCode);
      if (Number.isInteger(status)) {
        if (status >= 200 && status < 300) counts.http2xx += 1;
        else if (status >= 400 && status < 500) counts.http4xx += 1;
        else if (status >= 500 && status < 600) counts.http5xx += 1;
      }
      const message = typeof record?.message === "string" ? record.message : body.slice(0, 80);
      if (/"url":"\/health/.test(body.slice(0, 300))) counts.healthProbeRequests += 1;
      if (message.startsWith("runtime.sample")) {
        counts.runtimeSamples += 1;
        if (stamp && (!counts.newestRuntimeSampleAt || stamp > counts.newestRuntimeSampleAt)) counts.newestRuntimeSampleAt = stamp;
      }
      if (worker && message.startsWith("company_sheets_dispatch.drain")) {
        if (record?.outcome === "ok" || /outcome=ok\b/.test(body)) counts.sheetsDrainOk += 1;
        else counts.sheetsDrainNotOk += 1;
      }
      if (worker && message.startsWith("ghl_association_dispatch")) counts.ghlDrainLines += 1;
    },
  };
}

/** Aggregate-only reduction of a runtime log text. Never returns a line. */
export function aggregateLogText(text, sinceMs, options) {
  const aggregator = createLogAggregator(sinceMs, options);
  for (const line of text.split("\n")) aggregator.addLine(line);
  return aggregator.counts;
}

async function readLogAggregate(token, appId, componentName, sinceMs, worker) {
  const live = await doGet(token, `/v2/apps/${encodeURIComponent(appId)}/components/${encodeURIComponent(componentName)}/logs`, {
    type: "RUN",
    follow: "false",
  });
  const denied = denial(live);
  if (denied) return { status: live.status, observedAt: live.observedAt, available: false, gap: denied };
  const url = typeof live.body?.live_url === "string" ? live.body.live_url : typeof live.body?.historic_urls?.[0] === "string" ? live.body.historic_urls[0] : null;
  if (!url) return { status: live.status, observedAt: live.observedAt, available: false, gap: "no_log_stream_url" };
  try {
    const target = new URL(url);
    if (target.protocol !== "https:") return { status: live.status, observedAt: live.observedAt, available: false, gap: "log_stream_scheme_not_allowed" };
    const response = await fetch(target, { method: "GET", redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2) });
    if (!response.ok || !response.body) return { status: response.status, observedAt: iso(), available: false, gap: "log_stream_unreadable" };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const aggregator = createLogAggregator(sinceMs, { worker });
    let received = 0;
    let carry = "";
    let truncated = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      carry += decoder.decode(value, { stream: true });
      const lines = carry.split("\n");
      carry = lines.pop() ?? "";
      for (const line of lines) aggregator.addLine(line);
      if (received >= LOG_READ_CAP_BYTES) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
    if (carry) aggregator.addLine(carry);
    return { status: response.status, observedAt: iso(), available: true, bytesRead: received, truncated, counts: aggregator.counts, gap: truncated ? "log_read_capped_partial_window" : null };
  } catch (err) {
    return { status: 0, observedAt: iso(), available: false, gap: safeCode(err instanceof Error ? err.name : "log_read_failed") };
  }
}

function entry(capability, endpoint, permission, result, extra) {
  const denied = denial(result);
  return {
    capability,
    endpoint,
    requiredPermission: permission,
    httpStatus: result.status,
    observedAt: result.observedAt,
    window: extra.window ?? null,
    dataAvailable: !denied && extra.available !== false,
    result: denied ? null : extra.result ?? null,
    gap: denied ?? extra.gap ?? null,
  };
}

export async function runAudit({ token, appName = "sa360", now = new Date() }) {
  const matrix = [];
  const end = Math.floor(now.getTime() / 1000);
  const hourStart = end - 3600;
  const dayStart = end - 24 * 3600;
  const windowHour = { from: new Date(hourStart * 1000).toISOString(), to: now.toISOString(), key: "1h" };
  const windowDay = { from: new Date(dayStart * 1000).toISOString(), to: now.toISOString(), key: "24h" };

  const apps = await doGet(token, "/v2/apps", { per_page: MAX_APPS });
  const appList = Array.isArray(apps.body?.apps) ? apps.body.apps.slice(0, MAX_APPS).map(projectApp) : [];
  matrix.push(
    entry("1. App Platform application status", "GET /v2/apps", REQUIRED_PERMISSION.apps, apps, {
      window: { point_in_time: now.toISOString() },
      result: { appCount: appList.length, apps: appList },
    })
  );
  const target = appList.find((app) => app.name === appName) ?? null;
  if (!target || !target.id) {
    return { generatedAt: iso(now), targetApp: appName, targetFound: false, matrix };
  }

  const deployments = await doGet(token, `/v2/apps/${target.id}/deployments`, { per_page: 3 });
  const deploymentList = Array.isArray(deployments.body?.deployments) ? deployments.body.deployments.slice(0, 3).map(projectDeployment) : [];
  matrix.push(
    entry("2. Active deployment ids and commit SHAs", "GET /v2/apps/{app_id}/deployments", REQUIRED_PERMISSION.deployments, deployments, {
      window: { latest: 3 },
      result: { activeDeploymentId: target.activeDeploymentId, deployments: deploymentList },
    })
  );
  const active = deploymentList.find((d) => d.id === target.activeDeploymentId) ?? deploymentList[0] ?? null;
  matrix.push(
    entry("3. Component state (api, worker, admin, portal, migration)", "GET /v2/apps (spec projection) and /deployments", REQUIRED_PERMISSION.apps, apps, {
      window: { point_in_time: now.toISOString() },
      result: {
        activeDeploymentPhase: active?.phase ?? null,
        components: target.components.map((component) => ({
          ...component,
          deployedCommit: active?.components.find((c) => c.name === component.name)?.sourceCommitHash ?? null,
        })),
        migrationJobPresent: target.components.some((c) => c.kind === "job"),
      },
    })
  );

  const metricComponent = async (name, metric, start) =>
    doGet(token, `/v2/monitoring/metrics/apps/${metric}`, { app_id: target.id, app_component: name, start, end });
  const perComponent = async (metric, start, windowObj, capability, permission) => {
    const rows = [];
    let firstDenied = null;
    let lastResult = null;
    for (const component of target.components) {
      if (!component.name) continue;
      const result = await metricComponent(component.name, metric, start);
      lastResult = result;
      const denied = denial(result);
      if (denied && !firstDenied) firstDenied = { status: result.status, gap: denied, observedAt: result.observedAt };
      rows.push({ component: component.name, httpStatus: result.status, summary: denied ? null : summarizeSeries(result.body) });
    }
    matrix.push({
      capability,
      endpoint: `GET /v2/monitoring/metrics/apps/${metric}`,
      requiredPermission: permission,
      httpStatus: firstDenied?.status ?? lastResult?.status ?? 0,
      observedAt: lastResult?.observedAt ?? iso(),
      window: windowObj,
      dataAvailable: !firstDenied && rows.some((r) => r.summary && r.summary.points > 0),
      result: firstDenied ? null : { components: rows },
      gap: firstDenied?.gap ?? (rows.every((r) => !r.summary || r.summary.points === 0) ? "no_datapoints_in_window" : null),
    });
  };
  await perComponent("cpu_percentage", hourStart, windowHour, "4. CPU utilization by component", REQUIRED_PERMISSION.metrics);
  await perComponent("memory_percentage", hourStart, windowHour, "5. Memory utilization by component", REQUIRED_PERMISSION.metrics);
  await perComponent("restart_count", dayStart, windowDay, "6. Container restart counts", REQUIRED_PERMISSION.metrics);

  const bandwidth = await doGet(token, `/v2/apps/${target.id}/metrics/bandwidth_daily`);
  const bw = Array.isArray(bandwidth.body?.app_bandwidth_usage) ? bandwidth.body.app_bandwidth_usage : bandwidth.body?.app_bandwidth_usage ? [bandwidth.body.app_bandwidth_usage] : [];
  matrix.push(
    entry("7. Bandwidth and resource utilization", "GET /v2/apps/{app_id}/metrics/bandwidth_daily", REQUIRED_PERMISSION.bandwidth, bandwidth, {
      window: { granularity: "daily" },
      available: bw.length > 0,
      result: { rows: bw.slice(0, 3).map((row) => ({ appId: row?.app_id ?? null, date: bandwidth.body?.date ?? null, usageBytes: row?.bandwidth_bytes ?? null })) },
      gap: bw.length === 0 ? "no_bandwidth_rows" : null,
    })
  );

  const logRows = [];
  for (const component of target.components) {
    if (!component.name || component.kind === "job" || component.kind === "static_site") continue;
    const aggregate = await readLogAggregate(token, target.id, component.name, now.getTime() - 24 * 3600 * 1000, component.kind === "worker");
    logRows.push({ component: component.name, ...aggregate });
  }
  const logsAnyAvailable = logRows.some((row) => row.available);
  matrix.push({
    capability: "8. Runtime logs (sanitized aggregate counts only)",
    endpoint: "GET /v2/apps/{app_id}/components/{component}/logs?type=RUN then the returned stream URL (not recorded)",
    requiredPermission: REQUIRED_PERMISSION.logs,
    httpStatus: logRows[0]?.status ?? 0,
    observedAt: logRows[0]?.observedAt ?? iso(),
    window: { requested: "24h", note: "App Platform retains a bounded buffer; the observed span is oldestAt..newestAt." },
    dataAvailable: logsAnyAvailable,
    result: { components: logRows.map(({ component, status, available, bytesRead, truncated, counts, gap }) => ({ component, httpStatus: status, available, bytesRead: bytesRead ?? null, truncated: truncated ?? null, counts: counts ?? null, gap })) },
    gap: logsAnyAvailable ? null : logRows[0]?.gap ?? "no_components",
  });

  const databases = await doGet(token, "/v2/databases");
  const clusters = Array.isArray(databases.body?.databases) ? databases.body.databases : [];
  const projected = clusters.slice(0, 10).map((db) => ({
    engine: safeCode(db?.engine),
    version: typeof db?.version === "string" ? db.version.slice(0, 16) : null,
    status: safeCode(db?.status),
    region: safeCode(db?.region),
    size: safeCode(db?.size),
    numNodes: Number.isInteger(db?.num_nodes) ? db.num_nodes : null,
    storageSizeMib: Number.isInteger(db?.storage_size_mib) ? db.storage_size_mib : null,
    createdAt: typeof db?.created_at === "string" ? db.created_at : null,
    privateNetwork: Boolean(db?.private_network_uuid),
    maintenanceDay: safeCode(db?.maintenance_window?.day),
    id: typeof db?.id === "string" ? db.id : null,
    name: typeof db?.name === "string" ? db.name : null,
  }));
  const pg = projected.filter((db) => db.engine === "pg");
  const valkey = projected.filter((db) => db.engine === "valkey" || db.engine === "redis");
  matrix.push(
    entry("9. PostgreSQL cluster availability and monitoring metrics", "GET /v2/databases", REQUIRED_PERMISSION.databases, databases, {
      window: { point_in_time: now.toISOString() },
      available: pg.length > 0,
      result: { clusters: pg, metricsEndpoint: "not_attempted: managed-database metrics require the per-cluster metrics credential, which this audit is forbidden to retrieve" },
      gap: pg.length === 0 ? "no_postgres_cluster_visible" : "database_metrics_need_metrics_credential_not_retrieved",
    })
  );
  matrix.push(
    entry("10. Valkey cluster availability and monitoring metrics", "GET /v2/databases", REQUIRED_PERMISSION.databases, databases, {
      window: { point_in_time: now.toISOString() },
      available: valkey.length > 0,
      result: { clusters: valkey, metricsEndpoint: "not_attempted: managed-database metrics require the per-cluster metrics credential, which this audit is forbidden to retrieve" },
      gap: valkey.length === 0 ? "no_valkey_cluster_visible" : "database_metrics_need_metrics_credential_not_retrieved",
    })
  );

  const uptime = await doGet(token, "/v2/uptime/checks", { per_page: 20 });
  const checks = Array.isArray(uptime.body?.checks) ? uptime.body.checks : [];
  matrix.push(
    entry("11a. Uptime checks", "GET /v2/uptime/checks", REQUIRED_PERMISSION.uptime, uptime, {
      window: { point_in_time: now.toISOString() },
      result: { count: checks.length, checks: checks.slice(0, 20).map((c) => ({ type: safeCode(c?.type), enabled: c?.enabled === true, regions: Array.isArray(c?.regions) ? c.regions.length : 0 })) },
    })
  );
  const alerts = await doGet(token, "/v2/monitoring/alerts", { per_page: 50 });
  const policies = Array.isArray(alerts.body?.policies) ? alerts.body.policies : [];
  matrix.push(
    entry("11b. Monitoring alert policies", "GET /v2/monitoring/alerts", REQUIRED_PERMISSION.alertPolicies, alerts, {
      window: { point_in_time: now.toISOString() },
      result: { count: policies.length, policies: policies.slice(0, 50).map((p) => ({ type: safeCode(p?.type), enabled: p?.enabled === true, compare: safeCode(p?.compare), window: safeCode(p?.window), notifyEmail: Array.isArray(p?.alerts?.email) ? p.alerts.email.length : 0, notifySlack: Array.isArray(p?.alerts?.slack) ? p.alerts.slack.length : 0 })) },
    })
  );
  const appAlerts = await doGet(token, `/v2/apps/${target.id}/alerts`);
  const appAlertList = Array.isArray(appAlerts.body?.alerts) ? appAlerts.body.alerts : [];
  matrix.push(
    entry("11c. App Platform alert policies", "GET /v2/apps/{app_id}/alerts", REQUIRED_PERMISSION.appAlerts, appAlerts, {
      window: { point_in_time: now.toISOString() },
      result: { count: appAlertList.length, alerts: appAlertList.slice(0, 40).map((a) => ({ rule: safeCode(a?.spec?.rule), component: typeof a?.component_name === "string" ? a.component_name : null, emails: Array.isArray(a?.emails) ? a.emails.length : 0, slackWebhooks: Array.isArray(a?.slack_webhooks) ? a.slack_webhooks.length : 0, phase: safeCode(a?.phase) })) },
    })
  );

  const domainStates = target.domains;
  matrix.push({
    capability: "12. DNS and networking state (relevant slice only)",
    endpoint: "GET /v2/apps (spec.domains projection); DigitalOcean DNS (/v2/domains) intentionally not queried",
    requiredPermission: REQUIRED_PERMISSION.domains,
    httpStatus: apps.status,
    observedAt: apps.observedAt,
    window: { point_in_time: now.toISOString() },
    dataAvailable: domainStates.length > 0,
    result: { appDomains: domainStates, note: "Public DNS is served by an external provider in front of App Platform per the O01 architecture audit; DigitalOcean DNS records are not relevant and were not read." },
    gap: null,
  });

  return { generatedAt: iso(now), targetApp: appName, targetFound: true, matrix };
}

async function main() {
  const args = process.argv.slice(2);
  const nameIndex = args.indexOf("--app-name");
  const appName = nameIndex >= 0 && args[nameIndex + 1] ? args[nameIndex + 1] : "sa360";
  if (args.some((arg) => /token|key/i.test(arg))) {
    process.stderr.write("Credentials are read from DIGITALOCEAN_MONITORING_TOKEN only.\n");
    process.exit(2);
  }
  const token = (process.env.DIGITALOCEAN_MONITORING_TOKEN ?? "").trim();
  if (!token) {
    process.stderr.write("DIGITALOCEAN_MONITORING_TOKEN is not set.\n");
    process.exit(2);
  }
  const report = await runAudit({ token, appName });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    process.stderr.write(`Audit failed: ${err instanceof Error ? err.name : "error"}\n`);
    process.exit(1);
  });
}
