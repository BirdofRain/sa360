import test from "node:test";
import assert from "node:assert/strict";
import {
  decideLegacyIntakeIdentity,
  isLegacyReplayGuardEnabled,
} from "./leadcapture-legacy-replay-guard.js";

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

test("a disabled guard always inserts, preserving pre-guard behavior", () => {
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: false,
      sourceLeadIdGenerated: false,
      existing: { normalized: true },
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
    }),
    { outcome: "create_new", reason: "no_existing_event" }
  );
});

test("a provider lead id replays regardless of age", () => {
  // The provider resends the original payload, and a manual resend has no
  // deadline, so a provider id stays collapsible for as long as the row exists.
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: false,
      existing: { normalized: true },
    }),
    { outcome: "replay_existing", reason: "provider_source_lead_id" }
  );
});

test("a synthesized identity is never collapsed, at any age", () => {
  // The content hash cannot tell a retry from a second genuine submission that
  // shares route key, phone, email and a date-only submitted_at. No window is
  // safe, so intake records the lead and the fix is a provider id.
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: true,
      existing: { normalized: true },
    }),
    { outcome: "create_new", reason: "synthesized_identity_not_collapsible" }
  );
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: true,
      existing: { normalized: false },
    }),
    { outcome: "create_new", reason: "synthesized_identity_not_collapsible" }
  );
});

test("an un-normalized existing event is resumed rather than replayed", () => {
  // An interrupted first attempt left a row with no normalized payload. Finishing
  // it in place avoids both a duplicate lead and a lead stuck at `received`.
  assert.deepEqual(
    decideLegacyIntakeIdentity({
      guardEnabled: true,
      sourceLeadIdGenerated: false,
      existing: { normalized: false },
    }),
    { outcome: "resume_existing", reason: "provider_source_lead_id" }
  );
});
