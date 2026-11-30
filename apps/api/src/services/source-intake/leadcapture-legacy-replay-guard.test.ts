import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LEGACY_REPLAY_WINDOW_SECONDS,
  decideLegacyIntakeIdentity,
  isLegacyReplayGuardEnabled,
  resolveLegacyReplayWindow,
} from "./leadcapture-legacy-replay-guard.js";

const NOW = new Date("2026-11-30T12:00:00.000Z");

function minutesBefore(minutes: number): Date {
  return new Date(NOW.getTime() - minutes * 60_000);
}

test("guard is off when the flag is unset, so merging changes no behavior", () => {
  assert.equal(isLegacyReplayGuardEnabled({}), false);
  assert.equal(isLegacyReplayGuardEnabled({ SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD: "" }), false);
  assert.equal(isLegacyReplayGuardEnabled({ SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD: "   " }), false);
});

test("guard turns on only for an explicit opt-in value", () => {
  for (const value of ["true", "TRUE", "on", "1", "yes", " on "]) {
    assert.equal(
      isLegacyReplayGuardEnabled({ SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD: value }),
      true,
      `expected ${JSON.stringify(value)} to enable the guard`
    );
  }
  // Anything else stays off, including a value meant to disable it and a typo.
  for (const value of ["off", "false", "0", "no", "enabled", "maybe"]) {
    assert.equal(
      isLegacyReplayGuardEnabled({ SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD: value }),
      false,
      `expected ${JSON.stringify(value)} to leave the guard off`
    );
  }
});

test("replay window defaults, parses, and reports an unusable value", () => {
  assert.deepEqual(resolveLegacyReplayWindow({}), {
    seconds: DEFAULT_LEGACY_REPLAY_WINDOW_SECONDS,
    source: "default",
  });
  assert.deepEqual(
    resolveLegacyReplayWindow({ SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS: "60" }),
    { seconds: 60, source: "env" }
  );
  assert.deepEqual(
    resolveLegacyReplayWindow({ SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS: "0" }),
    { seconds: 0, source: "env" }
  );
  // An unusable value keeps intake running on the default and is reported so
  // the caller can log it rather than silently widening or closing the window.
  for (const bad of ["abc", "-5", "NaN"]) {
    assert.deepEqual(
      resolveLegacyReplayWindow({ SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS: bad }),
      { seconds: DEFAULT_LEGACY_REPLAY_WINDOW_SECONDS, source: "invalid_env" },
      `expected ${JSON.stringify(bad)} to fall back visibly`
    );
  }
});

test("a disabled guard always inserts, preserving pre-guard behavior", () => {
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: false,
      sourceLeadIdGenerated: false,
      existing: { receivedAt: minutesBefore(1), normalized: true },
      now: NOW,
      windowSeconds: 900,
    }),
    { outcome: "create_new", reason: "guard_disabled" }
  );
});

test("no existing event inserts", () => {
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: false,
      existing: null,
      now: NOW,
      windowSeconds: 900,
    }),
    { outcome: "create_new", reason: "no_existing_event" }
  );
});

test("a provider lead id replays regardless of age", () => {
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: false,
      existing: { receivedAt: minutesBefore(60 * 24 * 30), normalized: true },
      now: NOW,
      windowSeconds: 900,
    }),
    { outcome: "replay_existing", reason: "provider_source_lead_id" }
  );
});

test("a generated id replays only inside the window", () => {
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: true,
      existing: { receivedAt: minutesBefore(5), normalized: true },
      now: NOW,
      windowSeconds: 900,
    }),
    { outcome: "replay_existing", reason: "generated_fingerprint_within_window" }
  );

  // Past the window the content hash may describe a genuinely separate
  // submission, so intake keeps recording a distinct lead.
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: true,
      existing: { receivedAt: minutesBefore(16), normalized: true },
      now: NOW,
      windowSeconds: 900,
    }),
    { outcome: "create_new", reason: "generated_fingerprint_window_elapsed" }
  );
});

test("the generated window boundary is inclusive", () => {
  assert.equal(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: true,
      existing: { receivedAt: new Date(NOW.getTime() - 900_000), normalized: true },
      now: NOW,
      windowSeconds: 900,
    }).outcome,
    "replay_existing"
  );
  assert.equal(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: true,
      existing: { receivedAt: new Date(NOW.getTime() - 900_001), normalized: true },
      now: NOW,
      windowSeconds: 900,
    }).outcome,
    "create_new"
  );
});

test("a stored receipt in the future does not widen the window", () => {
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: true,
      existing: { receivedAt: new Date(NOW.getTime() + 3_600_000), normalized: true },
      now: NOW,
      windowSeconds: 900,
    }),
    { outcome: "create_new", reason: "generated_fingerprint_window_elapsed" }
  );
});

test("an un-normalized existing event is resumed rather than replayed", () => {
  // An interrupted first attempt left a row with no normalized payload. Finishing
  // it in place avoids both a duplicate lead and a lead stuck at `received`.
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: false,
      existing: { receivedAt: minutesBefore(1), normalized: false },
      now: NOW,
      windowSeconds: 900,
    }),
    { outcome: "resume_existing", reason: "provider_source_lead_id" }
  );
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: true,
      existing: { receivedAt: minutesBefore(1), normalized: false },
      now: NOW,
      windowSeconds: 900,
    }),
    { outcome: "resume_existing", reason: "generated_fingerprint_within_window" }
  );
});
