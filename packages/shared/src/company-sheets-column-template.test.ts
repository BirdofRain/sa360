import assert from "node:assert/strict";
import test from "node:test";

import {
  COMPANY_SHEETS_UNMAPPED_SAMPLE_LABELS,
  COMPANY_SHEETS_V3_COLUMNS,
  COMPANY_SHEETS_V3_HEADER,
  COMPANY_SHEETS_V3_TEMPLATE_SCOPE,
  companySheetsTemplateChangesWithNiche,
  companySheetsTemplateNiche,
  companySheetsV3HeaderMatches,
} from "./company-sheets-column-template.ts";

test("v3 keeps identity columns first and niche questions after them", () => {
  const groups = COMPANY_SHEETS_V3_COLUMNS.map((column) => column.group);
  const nicheAt = groups.indexOf("niche");
  const enrichedAt = groups.indexOf("enriched");
  const technicalAt = groups.indexOf("technical");
  assert.ok(nicheAt > 0);
  assert.ok(groups.slice(0, nicheAt).every((group) => group === "identity"));
  assert.ok(enrichedAt > nicheAt);
  assert.ok(technicalAt > enrichedAt);
  assert.deepEqual(COMPANY_SHEETS_V3_HEADER.slice(0, 5), ["Date", "Client Name", "Phone", "Email", "State"]);
  assert.equal(COMPANY_SHEETS_V3_COLUMNS[0]?.sourceField, "submitted_at");
  assert.equal(COMPANY_SHEETS_V3_COLUMNS[1]?.sourceField, "full_name");
  assert.match(COMPANY_SHEETS_V3_COLUMNS[1]?.help ?? "", /not the purchasing agent/);
  assert.match(COMPANY_SHEETS_V3_COLUMNS[0]?.help ?? "", /not the delivery time/);
});

test("v3 maps stored lead type, DOB, notes, and niche answers on one header", () => {
  const byField = new Map(COMPANY_SHEETS_V3_COLUMNS.map((column) => [column.sourceField, column.header]));
  assert.equal(byField.get("lead_type"), "Lead Type");
  assert.equal(byField.get("date_of_birth"), "DOB");
  assert.equal(byField.get("notes"), "Notes");
  assert.equal(byField.get("primary_reason"), "Primary Reason");
  assert.equal(byField.get("primary_concern"), "Primary Concern");
  assert.equal(byField.get("disability_rating"), "Disability Rating");
  assert.equal(byField.get("healthcare_profession"), "Healthcare Profession");
  assert.equal(byField.get("rig_type"), "Rig Type");
  assert.equal(byField.get("company_or_independent"), "Company or Independent");
  assert.equal(byField.get("homeowner"), "Homeowner");
  assert.equal(byField.get("house_type"), "House Type");
  assert.equal(COMPANY_SHEETS_UNMAPPED_SAMPLE_LABELS.length, 0);
  assert.equal(new Set(COMPANY_SHEETS_V3_COLUMNS.map((column) => column.sourceField)).size, COMPANY_SHEETS_V3_COLUMNS.length);
  assert.equal(COMPANY_SHEETS_V3_HEADER.includes("ip_address"), false);
  assert.equal(COMPANY_SHEETS_V3_HEADER.includes("user_agent"), false);
  assert.equal(COMPANY_SHEETS_V3_HEADER.includes("fbclid"), false);
});

test("niche classification does not change the shared v3 header", () => {
  assert.equal(companySheetsTemplateNiche("vet"), "vet");
  assert.equal(companySheetsTemplateNiche("VET_FEX"), "vet");
  assert.equal(companySheetsTemplateNiche("nurse"), "unsupported");
  assert.equal(companySheetsTemplateNiche("trucker"), "unsupported");
  assert.equal(companySheetsTemplateNiche("mortgage"), "unsupported");
  assert.equal(companySheetsTemplateNiche(""), "unsupported");
  assert.equal(companySheetsTemplateChangesWithNiche(), false);
  assert.equal(COMPANY_SHEETS_V3_TEMPLATE_SCOPE, "shared");
  assert.equal(companySheetsV3HeaderMatches([...COMPANY_SHEETS_V3_HEADER, "extra"]), true);
  assert.equal(companySheetsV3HeaderMatches(["Date"]), false);
});

import { COMPANY_SHEETS_NICHE_TEMPLATES, companySheetsNicheTemplate, companySheetsNicheTemplateForSchema } from "./company-sheets-niche-template.ts";

test("each niche keeps the corresponding ordered v3 fields and delivery identity", () => {
  for (const template of COMPANY_SHEETS_NICHE_TEMPLATES) {
    assert.deepEqual(template.header, template.indexes.map((index) => COMPANY_SHEETS_V3_HEADER[index]));
    assert.ok(template.header.includes("delivery_row_id"));
    assert.ok(template.header.includes("Lead Type"));
    assert.equal(companySheetsNicheTemplateForSchema(template.schemaVersion), template);
    assert.equal(companySheetsNicheTemplate(template.inventoryNicheKey), template);
  }
  assert.equal(companySheetsNicheTemplate("MORTGAGE")?.nicheKey, "MTG");
  assert.equal(companySheetsNicheTemplate("unknown"), null);
  const vet = companySheetsNicheTemplate("n_veteran")!;
  const trucker = companySheetsNicheTemplate("trucker_life")!;
  assert.ok(vet.header.includes("Branch of Service"));
  assert.ok(!vet.header.includes("Rig Type"));
  assert.ok(trucker.header.includes("Rig Type"));
  assert.ok(!trucker.header.includes("Branch of Service"));
  const mortgage = companySheetsNicheTemplate("VET_MORTGAGE")!;
  assert.ok(mortgage.header.includes("House Type") && mortgage.header.includes("Branch of Service"));
});
