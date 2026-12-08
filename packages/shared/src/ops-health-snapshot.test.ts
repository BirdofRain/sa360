import assert from "node:assert/strict";
import test from "node:test";

import {
  ROLLOUT_FLAG_ALLOWLIST,
  collectRolloutFlags,
  component,
  computeOverall,
  demoteExpiredSnapshot,
  freshnessOf,
  scanForSensitiveContent,
  type Evidence,
  type HealthComponent,
  type OperationalHealthSnapshot,
} from "./ops-health-snapshot.js";

const evidence = (observedAt: string | null): Evidence => ({
  source: "test",
  observedAt,
  ageSeconds: observedAt ? 5 : null,
  basis: "receipt",
});

test("healthy requires positive evidence; empty or null evidence is demoted to UNVERIFIED", () => {
  const noEvidence = component({ id: "a", label: "a", required: true, status: "VERIFIED_HEALTHY" });
  assert.equal(noEvidence.status, "UNVERIFIED");
  assert.equal(noEvidence.reason, "healthy_requires_positive_evidence");
  const nullObserved = component({ id: "a", label: "a", required: true, status: "VERIFIED_HEALTHY", evidence: [evidence(null)] });
  assert.equal(nullObserved.status, "UNVERIFIED");
  const ok = component({ id: "a", label: "a", required: true, status: "VERIFIED_HEALTHY", evidence: [evidence("2026-01-01T00:00:00.000Z")] });
  assert.equal(ok.status, "VERIFIED_HEALTHY");
});

test("UNVERIFIED always carries a reason and non-UNVERIFIED never does", () => {
  assert.equal(component({ id: "a", label: "a", required: true, status: "UNVERIFIED" }).unverifiedReason, "not_collected");
  const warning = component({ id: "a", label: "a", required: true, status: "WARNING", unverifiedReason: "stale" });
  assert.equal(warning.unverifiedReason, undefined);
  assert.equal(component({ id: "a", label: "a", required: false, status: "NOT_APPLICABLE" }).reason, "not_applicable");
});

test("roll-up precedence is CRITICAL > WARNING > UNVERIFIED > healthy and ignores optional and N/A components", () => {
  const mk = (status: HealthComponent["status"], required = true): HealthComponent =>
    component({ id: status + required, label: "x", required, status, evidence: [evidence("2026-01-01T00:00:00.000Z")] });
  assert.equal(computeOverall([mk("VERIFIED_HEALTHY"), mk("VERIFIED_HEALTHY")]).status, "VERIFIED_HEALTHY");
  assert.equal(computeOverall([mk("VERIFIED_HEALTHY"), mk("UNVERIFIED")]).status, "UNVERIFIED");
  assert.equal(computeOverall([mk("UNVERIFIED"), mk("WARNING")]).status, "WARNING");
  assert.equal(computeOverall([mk("WARNING"), mk("CRITICAL")]).status, "CRITICAL");
  assert.equal(computeOverall([mk("VERIFIED_HEALTHY"), mk("CRITICAL", false)]).status, "VERIFIED_HEALTHY");
  assert.equal(computeOverall([mk("VERIFIED_HEALTHY"), mk("NOT_APPLICABLE")]).status, "VERIFIED_HEALTHY");
  assert.equal(computeOverall([]).status, "UNVERIFIED");
});

test("freshness boundaries", () => {
  const snap = { generatedAt: "2026-01-01T00:00:00.000Z", validUntil: "2026-01-01T00:15:00.000Z" };
  const t0 = Date.parse(snap.generatedAt);
  assert.equal(freshnessOf(snap, t0 + 60_000).state, "current");
  assert.equal(freshnessOf(snap, Date.parse(snap.validUntil)).state, "current");
  assert.equal(freshnessOf(snap, Date.parse(snap.validUntil) + 1).state, "expired");
  assert.equal(freshnessOf(null, t0).state, "missing");
  assert.equal(freshnessOf({ generatedAt: "nope", validUntil: "nope" }, t0).state, "missing");
});

test("an expired snapshot is demoted so it cannot read as current health", () => {
  const healthy = component({ id: "h", label: "h", required: true, status: "VERIFIED_HEALTHY", evidence: [evidence("2026-01-01T00:00:00.000Z")] });
  const critical = component({ id: "c", label: "c", required: true, status: "CRITICAL" });
  const na = component({ id: "n", label: "n", required: false, status: "NOT_APPLICABLE" });
  const snapshot = {
    components: [healthy, critical, na],
    overall: computeOverall([healthy, critical, na]),
    coverage: { statements: [], unverifiedComponents: [], staleComponents: [] },
  } as unknown as OperationalHealthSnapshot;
  const demoted = demoteExpiredSnapshot(snapshot);
  assert.equal(demoted.overall.status, "UNVERIFIED");
  assert.equal(demoted.overall.criticalCount, 0);
  assert.deepEqual(demoted.components.map((item) => item.status), ["UNVERIFIED", "UNVERIFIED", "NOT_APPLICABLE"]);
  assert.equal(demoted.components[0]?.unverifiedReason, "stale");
  assert.equal(demoted.components[0]?.reason, "expired_snapshot_was_verified_healthy");
  assert.deepEqual(demoted.coverage.staleComponents, ["h", "c"]);
  assert.equal(snapshot.components[0]?.status, "VERIFIED_HEALTHY");
});

test("rollout flags are allowlisted, coerced, and never carry raw values or secret-named keys", () => {
  const flags = collectRolloutFlags({
    SA360_GHL_ONGOING_DELIVERY_ENABLED: "true",
    SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED: "https://secret.example/hook",
    GHL_DELIVERY_ADAPTER_MODE: "live_canary",
    GHL_DELIVERY_ADAPTER_MAX_MODE: "weird-mode-value",
    ADMIN_API_KEY: "synthetic-secret",
    DATABASE_URL: "postgres://synthetic",
  });
  const byKey = Object.fromEntries(flags.map((flag) => [flag.key, flag.value]));
  assert.equal(byKey.SA360_GHL_ONGOING_DELIVERY_ENABLED, "true");
  assert.equal(byKey.SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED, "other");
  assert.equal(byKey.GHL_DELIVERY_ADAPTER_MODE, "live_canary");
  assert.equal(byKey.GHL_DELIVERY_ADAPTER_MAX_MODE, "other");
  assert.equal(byKey.SA360_OPS_HEALTH_SNAPSHOT_ENABLED, "unset");
  assert.equal("ADMIN_API_KEY" in byKey, false);
  assert.equal(flags.length, ROLLOUT_FLAG_ALLOWLIST.length);
  const serialized = JSON.stringify(flags);
  assert.equal(serialized.includes("synthetic"), false);
  assert.equal(serialized.includes("secret.example"), false);
  const filtered = collectRolloutFlags({ MY_SECRET_FLAG: "true", ADMIN_API_KEY: "x" }, ["MY_SECRET_FLAG", "ADMIN_API_KEY"]);
  assert.deepEqual(filtered, []);
});

test("the redaction scan catches contact data, credentials and connection strings", () => {
  const cases: Array<[string, string]> = [
    ["email", "lead jane.doe@example.com failed"],
    ["phone", "call 555-867-5309 now"],
    ["bearer", "Authorization: Bearer abcdefghijklmnop"],
    ["connection_string", "postgresql://user@host/db"],
    ["url_with_credentials", "https://user:pw@host.example/x"],
    ["private_key", "-----BEGIN RSA PRIVATE KEY-----"],
    ["api_key_like", "token sk-abcdefghijklmnopqrstuv"],
    ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"],
  ];
  for (const [name, text] of cases) assert.ok(scanForSensitiveContent(text).includes(name), name);
  assert.deepEqual(
    scanForSensitiveContent(JSON.stringify({ id: "hs_20260101T0000Z_production_abc1234", n: 12345, at: "2026-01-01T00:00:00.000Z" })),
    []
  );
});
