import assert from "node:assert/strict";
import test from "node:test";

import { component, computeOverall, demoteExpiredSnapshot, scanForSensitiveContent, type OperationalHealthSnapshot, type SnapshotEnvelope } from "./ops-health-snapshot.js";
import { renderHealthReport } from "./ops-health-report.js";

function snapshot(): OperationalHealthSnapshot {
  const components = [
    component({ id: "infra.postgres", label: "Postgres", required: true, status: "VERIFIED_HEALTHY", evidence: [{ source: "db:round_trip", observedAt: "2026-05-01T12:00:00.000Z", ageSeconds: 3, basis: "round_trip" }] }),
    component({ id: "worker.drain.sheets", label: "Company Sheets drain", required: true, status: "CRITICAL", reason: "drain_stalled" }),
    component({ id: "integrity.mapping_completeness", label: "Mapping | completeness", required: false, status: "UNVERIFIED", unverifiedReason: "not_collected", reason: "raw_payload_exception_not_approved" }),
    component({ id: "delivery.sms", label: "SMS", required: false, status: "NOT_APPLICABLE", reason: "flag_unset:SA360_GHL_LEAD_NOTICE_ENABLED" }),
  ];
  return {
    schema: "sa360.ops.health-snapshot",
    schemaVersion: "1.0.0",
    snapshotId: "hs_20260501T1200Z_production_abc1234",
    generatedAt: "2026-05-01T12:00:00.000Z",
    validUntil: "2026-05-01T12:15:00.000Z",
    environment: "production",
    partial: false,
    components,
    overall: computeOverall(components),
    windows: { primary: { key: "24h", from: "", to: "" }, short: { key: "1h", from: "", to: "" } },
    intake: { bySource: [], independentSourceTotals: "unavailable", countingNote: "Counts are what SA360 received. Source and canonical lead counts are never summed." },
    coverage: { statements: ["A completed drain is not customer delivery."], unverifiedComponents: [], staleComponents: [] },
  } as unknown as OperationalHealthSnapshot;
}

const envelope = (over: Partial<SnapshotEnvelope["freshness"]>, snap: OperationalHealthSnapshot | null): SnapshotEnvelope => ({
  ok: true,
  schema: "sa360.ops.health-snapshot",
  freshness: { state: "current", ageSeconds: 5, validUntil: snap?.validUntil ?? null, collectionEnabled: true, lastSuccessfulCollectionAt: "2026-05-01T12:00:00.000Z", lastAttemptedCollectionAt: "2026-05-01T12:00:00.000Z", lastAttemptOutcome: "success", lastFailureCode: null, consecutiveFailures: 0, servedAs: "current", ...over },
  snapshot: snap,
});

test("the report orders worst first, escapes table cells, and states what is unverified", () => {
  const text = renderHealthReport(envelope({}, snapshot()));
  assert.match(text, /Overall: \*\*CRITICAL\*\*/);
  assert.ok(text.indexOf("Company Sheets drain") < text.indexOf("| Postgres"), "critical before healthy");
  assert.ok(text.indexOf("| Postgres") < text.indexOf("| SMS"), "N/A last");
  assert.match(text, /Mapping \/ completeness/);
  assert.match(text, /## What could not be verified/);
  assert.match(text, /raw_payload_exception_not_approved/);
  assert.match(text, /never summed/);
  assert.deepEqual(scanForSensitiveContent(text), []);
});

test("an expired snapshot is labelled historical and every component reads UNVERIFIED", () => {
  const text = renderHealthReport(envelope({ state: "expired", servedAs: "historical_expired" }, demoteExpiredSnapshot(snapshot())));
  assert.match(text, /HISTORICAL, NOT CURRENT/);
  assert.match(text, /Overall: \*\*UNVERIFIED\*\*/);
  assert.equal(/\| VERIFIED_HEALTHY \|/.test(text), false);
  assert.equal(/\| CRITICAL \|/.test(text), false);
});

test("a missing snapshot reports UNVERIFIED and never invents health", () => {
  const text = renderHealthReport(envelope({ state: "missing", servedAs: "none", lastSuccessfulCollectionAt: null, lastAttemptedCollectionAt: null, lastAttemptOutcome: null, collectionEnabled: false }, null));
  assert.match(text, /Status: UNVERIFIED/);
  assert.match(text, /never recorded/);
  assert.equal(text.includes("VERIFIED_HEALTHY"), false);
});

test("rendering is deterministic", () => {
  const input = envelope({}, snapshot());
  assert.equal(renderHealthReport(input), renderHealthReport(input));
});
