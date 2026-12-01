import assert from "node:assert/strict";
import test from "node:test";

import {
  buildStaffGoogleStartPath,
  staffPostLoginLandingPath,
  staffPostLoginReturnPath,
} from "./staff-post-login-return.ts";

test("staffPostLoginReturnPath keeps in-app team workspace deep links", () => {
  assert.equal(staffPostLoginReturnPath("/team-workspace/alex_gross"), "/team-workspace/alex_gross");
  assert.equal(staffPostLoginReturnPath("/team-workspace/alex_gross?guide=information"), "/team-workspace/alex_gross");
});

test("staffPostLoginReturnPath rejects external and auth surfaces", () => {
  assert.equal(staffPostLoginReturnPath("https://evil.example/team-workspace"), null);
  assert.equal(staffPostLoginReturnPath("//evil.example/team-workspace"), null);
  assert.equal(staffPostLoginReturnPath("/login"), null);
  assert.equal(staffPostLoginReturnPath("/portal/orders"), null);
  assert.equal(staffPostLoginReturnPath("/staff/google/start"), null);
  assert.equal(staffPostLoginReturnPath("/team-workspace/../login"), null);
});

test("staffPostLoginLandingPath preserves workspace deep links", () => {
  assert.equal(
    staffPostLoginLandingPath("workspace", "/team-workspace/harbor_benefits"),
    "/team-workspace/harbor_benefits"
  );
  assert.equal(staffPostLoginLandingPath("workspace", "/clients/harbor_benefits"), "/team-workspace");
  assert.equal(staffPostLoginLandingPath("admin", "/clients/harbor_benefits"), "/clients/harbor_benefits");
});

test("buildStaffGoogleStartPath carries a validated next query", () => {
  assert.equal(
    buildStaffGoogleStartPath("/team-workspace/demo"),
    "/staff/google/start?next=%2Fteam-workspace%2Fdemo"
  );
  assert.equal(buildStaffGoogleStartPath("https://evil.example"), "/staff/google/start");
});