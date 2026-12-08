import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scanForSensitiveContent } from "@sa360/shared";

import { createMemoryOpsHealthStore, snapshotFixture } from "../test/ops-health-fixtures.js";
import { readSnapshotEnvelope } from "../services/ops-health/serve.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const auditPath = path.join(root, "scripts/do-monitoring-capability-audit.mjs");
const auditSource = readFileSync(auditPath, "utf8");

test("the DigitalOcean audit has no write method, one credential variable and no raw output paths", () => {
  assert.equal(/method:\s*"(POST|PUT|PATCH|DELETE)"/i.test(auditSource), false);
  assert.equal(/\.(post|put|patch|delete)\(/i.test(auditSource), false);
  const credentialReads = auditSource.match(/process\.env\.[A-Z_]+/g) ?? [];
  assert.deepEqual([...new Set(credentialReads)], ["process.env.DIGITALOCEAN_MONITORING_TOKEN"]);
  assert.equal(/writeFile|appendFile|console\.log\(\s*(spec|app|log)/.test(auditSource), false);
  assert.match(auditSource, /redirect:\s*"error"/);
});

test("the audit refuses to run without its dedicated token and never accepts one as an argument", () => {
  const env = { ...process.env };
  delete env.DIGITALOCEAN_MONITORING_TOKEN;
  const missing = spawnSync(process.execPath, [auditPath], { env, encoding: "utf8" });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /DIGITALOCEAN_MONITORING_TOKEN is not set/);
  const viaArg = spawnSync(process.execPath, [auditPath, "--token", "synthetic"], { env, encoding: "utf8" });
  assert.equal(viaArg.status, 2);
  assert.match(viaArg.stderr, /read from DIGITALOCEAN_MONITORING_TOKEN only/);
});

test("projections drop environment values, secret-named flags and unlisted fields", async () => {
  const audit = (await import(pathToFileURL(auditPath).href)) as {
    projectApp(app: unknown): unknown;
    projectEnvSummary(envs: unknown): { declaredFlags: Record<string, string>; credentialNamedPlaintext: number; secretType: number };
  };
  const summary = audit.projectEnvSummary([
    { key: "SA360_GHL_ONGOING_DELIVERY_ENABLED", type: "GENERAL", value: "true" },
    { key: "DATABASE_URL", type: "GENERAL", value: "postgres://synthetic:pw@127.0.0.1/x" },
    { key: "ADMIN_API_KEY", type: "SECRET", value: "synthetic-secret" },
    { key: "API_TOKEN_PLAIN", type: "GENERAL", value: "synthetic-token" },
  ]);
  assert.deepEqual(summary.declaredFlags, { SA360_GHL_ONGOING_DELIVERY_ENABLED: "true" });
  assert.equal(summary.credentialNamedPlaintext, 2);
  assert.equal(summary.secretType, 1);
  const projected = JSON.stringify(
    audit.projectApp({
      id: "app-1",
      updated_at: "2026-01-01T00:00:00Z",
      spec: {
        name: "sa360",
        region: "nyc",
        envs: [{ key: "DATABASE_URL", type: "GENERAL", value: "postgres://synthetic:pw@127.0.0.1/x" }],
        services: [{ name: "sa360-api", instance_size_slug: "apps-s-1vcpu-1gb", github: { repo: "synthetic/repo" }, run_command: "node secret.js", envs: [] }],
      },
    })
  );
  for (const forbidden of ["synthetic:pw", "synthetic/repo", "secret.js", "run_command"]) assert.equal(projected.includes(forbidden), false, forbidden);
  assert.deepEqual(scanForSensitiveContent(projected), []);
});

test("the report CLI renders a served envelope offline and rejects other input", async () => {
  const store = createMemoryOpsHealthStore();
  await store.writeLatestIfNewer(snapshotFixture({ generatedAt: new Date().toISOString() }), 60);
  const envelope = await readSnapshotEnvelope({ store, env: {}, now: new Date() });
  const script = path.join(root, "scripts/render-ops-health-report.mjs");
  const output = execFileSync(process.execPath, [script], { input: JSON.stringify(envelope), encoding: "utf8" });
  assert.match(output, /# SA360 operational health report/);
  assert.match(output, /Overall: \*\*VERIFIED_HEALTHY\*\*/);
  const bad = spawnSync(process.execPath, [script], { input: "{}", encoding: "utf8" });
  assert.equal(bad.status, 2);
});
