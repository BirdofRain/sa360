import assert from "node:assert/strict";
import test from "node:test";

import { HEARTBEAT_CONTRACTS, evaluateHeartbeatSend, isAllowedHeartbeatUrl } from "./ops-heartbeat-contract.js";

const NOW = Date.parse("2026-05-01T12:00:00.000Z");

test("each contract has a distinct secret variable, a grace of at least two periods, and a send condition", () => {
  assert.equal(HEARTBEAT_CONTRACTS.length, 4);
  assert.equal(new Set(HEARTBEAT_CONTRACTS.map((contract) => contract.urlEnv)).size, 4);
  for (const contract of HEARTBEAT_CONTRACTS) {
    assert.match(contract.urlEnv, /^BETTERSTACK_HEARTBEAT_URL_[A-Z_]+$/);
    assert.ok(contract.graceSeconds >= contract.cadenceSeconds * 2, contract.id);
    assert.ok(contract.sendWhen.length > 20 && contract.pausedWhen.length > 10);
  }
  assert.throws(() => {
    (HEARTBEAT_CONTRACTS as unknown as unknown[]).push({});
  });
});

test("worker heartbeat pings only on a fresh instrumentation beat", () => {
  assert.equal(evaluateHeartbeatSend({ id: "worker_process", lastInstrumentationBeatAt: "2026-05-01T11:59:40.000Z" }, NOW).send, true);
  assert.equal(evaluateHeartbeatSend({ id: "worker_process", lastInstrumentationBeatAt: "2026-05-01T11:50:00.000Z" }, NOW).send, false);
  assert.equal(evaluateHeartbeatSend({ id: "worker_process", lastInstrumentationBeatAt: null }, NOW).send, false);
  assert.equal(evaluateHeartbeatSend({ id: "worker_process", lastInstrumentationBeatAt: "garbage" }, NOW).send, false);
});

test("a drain pings only when healthy; stalled, failing, skipped, never observed and disabled never ping", () => {
  for (const id of ["ghl_drain", "sheets_drain"] as const) {
    for (const liveness of ["healthy_active", "healthy_idle"]) {
      assert.equal(evaluateHeartbeatSend({ id, enabled: true, liveness }, NOW).send, true, `${id} ${liveness}`);
    }
    for (const liveness of ["stalled", "failing", "skipped", "never_observed", "stuck_in_flight", null]) {
      assert.equal(evaluateHeartbeatSend({ id, enabled: true, liveness }, NOW).send, false, `${id} ${liveness}`);
    }
    assert.equal(evaluateHeartbeatSend({ id, enabled: false, liveness: "healthy_idle" }, NOW).send, false);
  }
});

test("snapshot heartbeat pings only on a full success", () => {
  assert.equal(evaluateHeartbeatSend({ id: "snapshot_generation", outcome: "success" }, NOW).send, true);
  for (const outcome of ["partial", "failed", "skipped_overlap", "disabled"] as const) {
    assert.equal(evaluateHeartbeatSend({ id: "snapshot_generation", outcome }, NOW).send, false, outcome);
  }
});

test("only https Better Stack hosts without embedded credentials are accepted", () => {
  assert.equal(isAllowedHeartbeatUrl("https://uptime.betterstack.com/api/v1/heartbeat/abc123"), true);
  assert.equal(isAllowedHeartbeatUrl("https://betteruptime.com/api/v1/heartbeat/abc123"), true);
  for (const bad of [
    undefined,
    "",
    "http://uptime.betterstack.com/api/v1/heartbeat/abc",
    "https://evil.example/api/v1/heartbeat/abc",
    "https://uptime.betterstack.com.evil.example/x",
    "https://user:pw@uptime.betterstack.com/x",
    "ftp://uptime.betterstack.com/x",
    "not a url",
  ]) {
    assert.equal(isAllowedHeartbeatUrl(bad), false, String(bad));
  }
});
