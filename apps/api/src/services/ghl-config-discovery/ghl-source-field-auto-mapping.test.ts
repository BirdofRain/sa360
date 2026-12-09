import assert from "node:assert/strict";
import test from "node:test";
import type { GhlDiscoveredCustomField } from "./ghl-config-discovery.types.js";
import { mergeDiscoveredSourceFieldAssignments } from "./ghl-source-field-auto-mapping.js";

function field(id: string, name: string, fieldKey: string, dataType = "TEXT"): GhlDiscoveredCustomField {
  return { id, name, fieldKey, dataType, key: null };
}

test("assigns verified contact fields including custom DOB and Age while preserving saved choices", () => {
  const saved = {
    desired_coverage: { ghlFieldKey: "contact.custom_coverage", requirement: "delivery_required" },
    primary_reason: "contact.agent_reason",
    sex: { ghlFieldKey: "manual_sex", requirement: "ignored" },
  };

  const fields = [
    field("age_id", "VET - Age", "contact.vet_age", "NUMERICAL"),
    field("dob_id", "Date of Birth", "contact.date_of_birth", "DATE"),
    field("coverage_id", "Desired Coverage", "contact.desired_coverage"),
    field("branch_id", "Military Branch", "contact.military_branch"),
    field("sex_id", "Sex", "contact.sex"),
    field("opportunity_id", "Beneficiary", "opportunity.beneficiary"),
    field("unknown_id", "Date", "contact.date", "DATE"),
    field("gender_id", "Gender", "contact.gender"),
  ];
  const expected = {
    ...saved,
    age: { ghlFieldKey: "age_id", requirement: "optional" },
    date_of_birth: { ghlFieldKey: "dob_id", requirement: "optional" },
    branch_of_service: { ghlFieldKey: "branch_id", requirement: "optional" },
  };

  assert.deepEqual(mergeDiscoveredSourceFieldAssignments(fields, saved), expected);
  assert.equal(mergeDiscoveredSourceFieldAssignments(fields, expected), undefined);
});

test("leaves ambiguous matches and fields already used by a saved mapping unassigned", () => {
  const fields = [
    field("age_1", "Age", "contact.age"),
    field("age_2", "VET - Age", "contact.vet_age"),
    field("conflict", "Primary Reason", "contact.desired_coverage"),
    field("used", "Beneficiary", "contact.beneficiary"),
  ];

  assert.equal(mergeDiscoveredSourceFieldAssignments(fields, {
    primary_reason: "contact.beneficiary",
  }), undefined);
});
