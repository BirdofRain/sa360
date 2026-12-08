import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import {
  DIAGNOSTICS_KEY_ENV,
  DIAGNOSTICS_KEY_HEADER,
  DIAGNOSTICS_KEY_MAX_LENGTH,
  DIAGNOSTICS_KEY_MIN_LENGTH,
  DIAGNOSTICS_ROUTE_ALLOWLIST,
  diagnosticsKeyHasValidShape,
  evaluateDiagnosticsKeyPolicy,
  getDiagnosticsReadKey,
  matchDiagnosticsRoute,
} from "./diagnostics-auth.js";

const SYNTHETIC_KEY = "synthetic-diagnostics-key-0001-abcdefghij";
const SYNTHETIC_ADMIN = "synthetic-admin-key-for-unit-tests-xyz";

const saved: Record<string, string | undefined> = {};
const NAMES = [DIAGNOSTICS_KEY_ENV, "ADMIN_API_KEY", "SA360_ADMIN_KEY", "SA360_ADMIN_API_KEY", "SA360_AUDIT_READONLY_KEY"];

before(() => {
  for (const name of NAMES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
});

after(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

test("the header and environment names are the documented contract", () => {
  assert.equal(DIAGNOSTICS_KEY_HEADER, "x-sa360-diagnostics-key");
  assert.equal(DIAGNOSTICS_KEY_ENV, "SA360_DIAGNOSTICS_READ_KEY");
});

test("the credential is read only from the supplied environment and is trimmed", () => {
  assert.equal(getDiagnosticsReadKey({}), undefined);
  assert.equal(getDiagnosticsReadKey({ [DIAGNOSTICS_KEY_ENV]: "   " }), undefined);
  assert.equal(getDiagnosticsReadKey({ [DIAGNOSTICS_KEY_ENV]: ` ${SYNTHETIC_KEY} ` }), SYNTHETIC_KEY);
  assert.equal(getDiagnosticsReadKey({ SA360_ADMIN_KEY: SYNTHETIC_KEY, ADMIN_API_KEY: SYNTHETIC_KEY }), undefined);
});

test("an absent, short, long, or malformed credential leaves the scoped lane closed", () => {
  assert.deepEqual(evaluateDiagnosticsKeyPolicy({}), { usable: false, reason: "unset" });
  assert.deepEqual(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: "a".repeat(DIAGNOSTICS_KEY_MIN_LENGTH - 1) }), {
    usable: false,
    reason: "too_short",
  });
  assert.deepEqual(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: "a".repeat(DIAGNOSTICS_KEY_MAX_LENGTH + 1) }), {
    usable: false,
    reason: "too_long",
  });
  assert.deepEqual(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: `${"a".repeat(30)} with space` }), {
    usable: false,
    reason: "bad_characters",
  });
  assert.deepEqual(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: `${"a".repeat(30)}\u00e9` }), {
    usable: false,
    reason: "bad_characters",
  });
  assert.deepEqual(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: SYNTHETIC_KEY }), { usable: true });
});

test("a credential that equals an administrator or audit key is unusable", () => {
  process.env.ADMIN_API_KEY = SYNTHETIC_KEY;
  assert.deepEqual(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: SYNTHETIC_KEY }), {
    usable: false,
    reason: "matches_other_credential",
  });
  delete process.env.ADMIN_API_KEY;

  process.env.SA360_ADMIN_KEY = SYNTHETIC_KEY;
  assert.equal(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: SYNTHETIC_KEY }).usable, false);
  delete process.env.SA360_ADMIN_KEY;

  process.env.SA360_AUDIT_READONLY_KEY = SYNTHETIC_KEY;
  assert.equal(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: SYNTHETIC_KEY }).usable, false);
  delete process.env.SA360_AUDIT_READONLY_KEY;

  process.env.ADMIN_API_KEY = SYNTHETIC_ADMIN;
  assert.deepEqual(evaluateDiagnosticsKeyPolicy({ [DIAGNOSTICS_KEY_ENV]: SYNTHETIC_KEY }), { usable: true });
  delete process.env.ADMIN_API_KEY;
});

test("header shape validation rejects control characters, separators and out-of-range lengths", () => {
  assert.equal(diagnosticsKeyHasValidShape(SYNTHETIC_KEY), true);
  assert.equal(diagnosticsKeyHasValidShape(`${SYNTHETIC_KEY}, ${SYNTHETIC_KEY}`), false);
  assert.equal(diagnosticsKeyHasValidShape(`${SYNTHETIC_KEY}\n`), false);
  assert.equal(diagnosticsKeyHasValidShape("short"), false);
  assert.equal(diagnosticsKeyHasValidShape("x".repeat(DIAGNOSTICS_KEY_MAX_LENGTH + 1)), false);
});

test("the route allowlist is exact, GET-only, and names no wildcard", () => {
  assert.deepEqual(
    DIAGNOSTICS_ROUTE_ALLOWLIST.map((grant) => `${grant.method} ${grant.pattern}`).sort(),
    [
      "GET /admin/v1/delivery-diagnostics/ghl-runs",
      "GET /admin/v1/delivery-diagnostics/ghl-runs/:runId",
      "GET /admin/v1/delivery-diagnostics/summary",
      "GET /admin/v1/operational-health/snapshot",
    ]
  );
  for (const grant of DIAGNOSTICS_ROUTE_ALLOWLIST) {
    assert.equal(grant.method, "GET");
    assert.equal(grant.pattern.includes("*"), false);
    assert.ok(Object.isFrozen(DIAGNOSTICS_ROUTE_ALLOWLIST));
  }
});

test("route matching is exact on method and registered pattern", () => {
  const summary = "/admin/v1/delivery-diagnostics/summary";
  assert.equal(matchDiagnosticsRoute("GET", summary)?.id, "summary");
  assert.equal(matchDiagnosticsRoute("HEAD", summary), null);
  assert.equal(matchDiagnosticsRoute("POST", summary), null);
  assert.equal(matchDiagnosticsRoute("GET", `${summary}/`), null);
  assert.equal(matchDiagnosticsRoute("GET", `${summary}/extra`), null);
  assert.equal(matchDiagnosticsRoute("GET", "/delivery-diagnostics/summary"), null);
  assert.equal(matchDiagnosticsRoute("GET", "/admin/v1/delivery-diagnostics"), null);
  assert.equal(matchDiagnosticsRoute("GET", "/admin/v1/delivery-runtime-mode"), null);
  assert.equal(matchDiagnosticsRoute("GET", "*"), null);
  assert.equal(matchDiagnosticsRoute("GET", undefined), null);
});
