import assert from "node:assert/strict";
import test from "node:test";

import { COMPANY_SHEETS_V3_HEADER } from "@sa360/shared";

import {
  COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION,
  COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2,
  COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3,
  COMPANY_SHEETS_LEAD_HEADER,
  COMPANY_SHEETS_LEAD_HEADER_V2,
  companySheetsCampaignHeader,
} from "../../lib/company-google-sheets-env.js";
import {
  CAMPAIGN_LEAD_TYPE_CONFLICT_DIAGNOSTIC,
  CAMPAIGN_LEAD_TYPE_MALFORMED_DIAGNOSTIC,
  CAMPAIGN_LEAD_TYPE_UNRESOLVED_DIAGNOSTIC,
  companySheetsCampaignRowValues,
  companySheetsValuesForSheetHeader,
  projectSheetsLeadType,
  sheetsCampaignDobAge,
} from "./company-sheets-campaign-row.js";
import { projectCampaignDobAge } from "../consumer-age/campaign-dob-age.js";
import { customRowProjection, explainDraftProjection, type ColumnAssignment } from "./company-sheets-custom-row.js";

const EXCLUDED = {
  ip: "203.0.113.50",
  agent: "SecretAgent/9",
  fbclid: "fbclid-secret",
  dob: "1979-04-12",
  disability: "40%",
  cert: "https://cert.example/secret",
};

function row(schemaVersion: string, payload: unknown, sourceLeadId: string | null = "provider-1") {
  return companySheetsCampaignRowValues({
    schemaVersion,
    stableRowId: "lead:client:evt",
    clientAccountId: "client",
    sourceLeadEventId: "evt",
    receivedAt: "2026-10-21T21:00:00.000Z",
    sourceLeadId,
    normalizedPayload: payload,
  });
}

function asMap(values: string[]): Record<string, string> {
  assert.equal(values.length, COMPANY_SHEETS_LEAD_HEADER_V2.length);
  return Object.fromEntries(COMPANY_SHEETS_LEAD_HEADER_V2.map((key, index) => [key, values[index] ?? ""]));
}

function excluded(payload: Record<string, unknown>) {
  return {
    ...payload,
    rawPayloadJson: { secret: "raw-json" },
    ip_address: EXCLUDED.ip,
    user_agent: EXCLUDED.agent,
    fbclid: EXCLUDED.fbclid,
    date_of_birth: EXCLUDED.dob,
    disability_rating: EXCLUDED.disability,
  };
}

/** Campaign-rule shape: canonical campaign id route, niche branch, no verification. */
function campaignRulePayload(): Record<string, unknown> {
  return excluded({
    phone: "5550100",
    contact: {
      first_name: "Ada",
      last_name: "Lovelace",
      email: "ada@example.com",
      phone: "+15550009999",
      phone_e164: "+15555550100",
      state: "TX",
      lead_uid: "leadcapture_io:lc-rule-1",
    },
    lead_details: {
      consumer_age: "47",
      coverage_amount: "$50,000",
      date_of_birth: EXCLUDED.dob,
      niche: { branch_of_service: "Army", disability_rating: EXCLUDED.disability },
    },
    routing: {
      source_intake: {
        lead_id: "lc-rule-1",
        source_lead_id_generated: false,
        submitted_at: "2026-10-21T20:59:00.000Z",
        sourceAttributes: {
          age: "99",
          best_time_to_call: "Evening",
          branch_of_service: "Navy",
          military_status: "Veteran",
          desired_coverage: "$100,000+",
          coverage_amount: "$10,000",
          primary_reason: "Family",
          marital_status: "Married",
          sex: "Female",
          ip_address: EXCLUDED.ip,
          user_agent: EXCLUDED.agent,
          fbclid: EXCLUDED.fbclid,
          date_of_birth: EXCLUDED.dob,
          disability_rating: EXCLUDED.disability,
          trustedform_cert_url: EXCLUDED.cert,
        },
        unmappedSourceFieldsJson: [{ key: "is_partial_lead", value: "false" }],
      },
    },
  });
}

/** Confirmed parent-url association shape, including verification and TrustedForm status. */
function sourceAssociationPayload() {
  return excluded({
    contact: {
      first_name: "Grace",
      last_name: "Hopper",
      email: "grace@example.com",
      phone_e164: "+15555550101",
      state: "VA",
    },
    lead_details: {
      beneficiary: "Spouse",
      coverage_amount: "",
    },
    routing: {
      source_intake: {
        lead_id: "lc-page-9",
        source_lead_id_generated: false,
        submitted_at: "2026-10-21T20:10:00.000Z",
        sourceAttributes: {
          age: "64",
          best_time_to_call: "Morning",
          branch_of_service: "Navy",
          military_status: "Retired",
          desired_coverage: "$250,000",
          primary_reason: "Burial",
          marital_status: "Widowed",
          sex: "Female",
          beneficiary: "Child",
          phone_verified: true,
          email_verified: false,
          ip_address: EXCLUDED.ip,
          user_agent: EXCLUDED.agent,
          fbclid: EXCLUDED.fbclid,
          trustedform_cert_url: EXCLUDED.cert,
        },
        unmappedSourceFieldsJson: [
          { key: "time_to_completion_minutes", value: 12 },
          { key: "trustedformCaptureStatus", value: "captured" },
          { key: "xxTrustedFormCertUrl", value: EXCLUDED.cert },
        ],
      },
    },
  });
}

test("v1 and v2 headers stay distinct and v1 is unchanged", () => {
  assert.deepEqual(companySheetsCampaignHeader(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION), COMPANY_SHEETS_LEAD_HEADER);
  assert.equal(COMPANY_SHEETS_LEAD_HEADER.length, 7);
  assert.deepEqual(
    companySheetsCampaignHeader(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2),
    COMPANY_SHEETS_LEAD_HEADER_V2
  );
  assert.deepEqual(COMPANY_SHEETS_LEAD_HEADER_V2.slice(0, 7), [...COMPANY_SHEETS_LEAD_HEADER]);
  assert.equal(companySheetsCampaignHeader("company_sheets_campaign_v9"), null);
  const header: readonly string[] = COMPANY_SHEETS_LEAD_HEADER_V2;
  assert.equal(header.includes("date_of_birth"), false);
  assert.equal(header.includes("disability_rating"), false);
  assert.equal(header.includes("ip_address"), false);
  assert.equal(header.includes("user_agent"), false);
  assert.equal(header.includes("fbclid"), false);
});

test("v3 uses generation time and does not replace a missing source timestamp", () => {
  assert.deepEqual(companySheetsCampaignHeader(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3), COMPANY_SHEETS_V3_HEADER);
  const values = row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3, campaignRulePayload(), "ignored");
  assert.ok(values);
  const mapped = Object.fromEntries(COMPANY_SHEETS_V3_HEADER.map((key, index) => [key, values?.[index] ?? ""]));
  assert.equal(mapped["Client Name"], "Ada Lovelace");
  assert.equal(mapped.Phone, "5550100");
  assert.equal(mapped["Branch of Service"], "Army");
  assert.match(mapped.Date, /2026/);
  assert.match(mapped.Date, /America\/New_York/);
  assert.equal(mapped.Date.includes("2026-10-21T20:59:00.000Z"), false);
  assert.match(mapped.Date, /16:59:00/);
  assert.equal(mapped.received_at, "2026-10-21T21:00:00.000Z");
  const v2 = asMap(row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2, campaignRulePayload(), "ignored") ?? []);
  assert.equal(v2.submitted_at, "2026-10-21T20:59:00.000Z");
  const missing = campaignRulePayload();
  const intake = (missing.routing as { source_intake: { submitted_at: string } }).source_intake;
  intake.submitted_at = "   ";
  const blank = row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3, missing, "ignored");
  const blankMap = Object.fromEntries(COMPANY_SHEETS_V3_HEADER.map((key, index) => [key, blank?.[index] ?? ""]));
  assert.equal(blankMap.Date, "");
  assert.equal(blankMap["Lead Type"], "");
  assert.equal(blankMap.DOB, EXCLUDED.dob);
  assert.equal(blankMap.Notes, "");
  assert.equal(mapped.DOB, EXCLUDED.dob);
  assert.equal(mapped["Disability Rating"], EXCLUDED.disability);
  assert.equal(mapped["Primary Reason"], "Family");
  assert.equal(mapped["Primary Concern"], "");
  assert.equal(mapped["Lead Type"], "");
  const v3Joined = values?.join("|") ?? "";
  for (const secret of [EXCLUDED.ip, EXCLUDED.agent, EXCLUDED.fbclid, EXCLUDED.cert]) {
    assert.equal(v3Joined.includes(secret), false);
  }
  const generatedOnly = campaignRulePayload();
  const intakeOnly = (generatedOnly.routing as { source_intake: { submitted_at: string; generated_at?: string } }).source_intake;
  intakeOnly.submitted_at = "";
  intakeOnly.generated_at = "2026-10-21T20:59:00.000Z";
  const fromGenerated = row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3, generatedOnly, "ignored");
  const generatedMap = Object.fromEntries(COMPANY_SHEETS_V3_HEADER.map((key, index) => [key, fromGenerated?.[index] ?? ""]));
  assert.match(generatedMap.Date, /16:59:00/);
  const v2Generated = asMap(row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2, generatedOnly, "ignored") ?? []);
  assert.equal(v2Generated.submitted_at, "");
});

test("campaign rule and source association leads share the v2 contract", () => {
  const rule = asMap(row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2, campaignRulePayload(), "ignored") ?? []);
  assert.equal(rule.full_name, "Ada Lovelace");
  assert.equal(rule.first_name, "Ada");
  assert.equal(rule.last_name, "Lovelace");
  assert.equal(rule.email, "ada@example.com");
  assert.equal(rule.phone, "5550100");
  assert.equal(rule.state, "TX");
  assert.equal(rule.provider_lead_id, "lc-rule-1");
  assert.equal(rule.consumer_age, "47");
  assert.equal(rule.best_time_to_call, "Evening");
  assert.equal(rule.branch_of_service, "Army");
  assert.equal(rule.military_status, "Veteran");
  assert.equal(rule.coverage_amount, "$50,000");
  assert.equal(rule.primary_reason, "Family");
  assert.equal(rule.marital_status, "Married");
  assert.equal(rule.sex, "Female");
  assert.equal(rule.beneficiary, "");
  assert.equal(rule.submitted_at, "2026-10-21T20:59:00.000Z");
  assert.equal(rule.completion_minutes, "");
  assert.equal(rule.phone_verified, "");
  assert.equal(rule.email_verified, "");
  assert.equal(rule.trustedform_status, "");

  const page = asMap(row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2, sourceAssociationPayload()) ?? []);
  assert.equal(page.full_name, "Grace Hopper");
  assert.equal(page.phone, "+15555550101");
  assert.equal(page.state, "VA");
  assert.equal(page.provider_lead_id, "lc-page-9");
  assert.equal(page.consumer_age, "64");
  assert.equal(page.branch_of_service, "Navy");
  assert.equal(page.coverage_amount, "$250,000");
  assert.equal(page.beneficiary, "Spouse");
  assert.equal(page.completion_minutes, "12");
  assert.equal(page.phone_verified, "true");
  assert.equal(page.email_verified, "false");
  assert.equal(page.trustedform_status, "captured");
  assert.equal(page.submitted_at, "2026-10-21T20:10:00.000Z");
});

test("missing answers stay blank and excluded values are not copied", () => {
  const values = row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2, {
    contact: { first_name: "Ada", email: "ada@example.com" },
    lead_details: { date_of_birth: EXCLUDED.dob },
    routing: {
      source_intake: {
        source_lead_id_generated: true,
        lead_id: "gen-should-not-export",
        sourceAttributes: {
          ip_address: EXCLUDED.ip,
          user_agent: EXCLUDED.agent,
          fbclid: EXCLUDED.fbclid,
          trustedform_cert_url: EXCLUDED.cert,
          date_of_birth: EXCLUDED.dob,
          disability_rating: EXCLUDED.disability,
        },
      },
    },
  }, "gen-should-not-export");
  const mapped = asMap(values ?? []);
  assert.equal(mapped.last_name, "");
  assert.equal(mapped.state, "");
  assert.equal(mapped.provider_lead_id, "");
  // Stored DOB with no age cell derives the campaign age. The ISO date stays off v2.
  assert.equal(mapped.consumer_age, "47");
  assert.equal(mapped.branch_of_service, "");
  assert.equal(mapped.coverage_amount, "");
  assert.equal(mapped.full_name, "Ada");
  const joined = values?.join("|") ?? "";
  for (const secret of Object.values(EXCLUDED)) assert.equal(joined.includes(secret), false);
  assert.equal(joined.includes("gen-should-not-export"), false);
  assert.equal(joined.includes("raw-json"), false);

  const v3 = row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3, {
    state: { lead_type: "NURSE" },
    contact: { first_name: "Ada", email: "ada@example.com", date_of_birth: EXCLUDED.dob },
    appointment: { notes: "appointment note must stay off the sheet" },
    disposition: { notes: "disposition note must stay off the sheet" },
    lead_details: {
      date_of_birth: "1988-04-12",
      niche: { healthcare_profession: "Registered Nurse", primary_concern: "Income protection" },
    },
    routing: {
      niche_key: "nurse",
      source_intake: {
        sourceAttributes: {
          ip_address: EXCLUDED.ip,
          user_agent: EXCLUDED.agent,
          fbclid: EXCLUDED.fbclid,
          trustedform_cert_url: EXCLUDED.cert,
          disability_rating: EXCLUDED.disability,
        },
        unmappedSourceFieldsJson: [
          { key: "Notes", value: "Call after 5" },
          { key: "comments", value: "not the notes column" },
        ],
      },
    },
  });
  const enriched = Object.fromEntries(COMPANY_SHEETS_V3_HEADER.map((key, index) => [key, v3?.[index] ?? ""]));
  assert.equal(enriched["Lead Type"], "NURSE");
  assert.equal(enriched.DOB, "1988-04-12");
  assert.equal(enriched.Notes, "Call after 5");
  assert.equal(enriched["Healthcare Profession"], "Registered Nurse");
  assert.equal(enriched["Primary Concern"], "Income protection");
  assert.equal(enriched["Primary Reason"], "");
  assert.equal(enriched["Disability Rating"], EXCLUDED.disability);
  const v3Joined = v3?.join("|") ?? "";
  for (const secret of [EXCLUDED.ip, EXCLUDED.agent, EXCLUDED.fbclid, EXCLUDED.cert]) {
    assert.equal(v3Joined.includes(secret), false);
  }
  assert.equal(v3Joined.includes("appointment note"), false);
  assert.equal(v3Joined.includes("disposition note"), false);
  assert.equal(v3Joined.includes("not the notes column"), false);

  const legacy = row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION, campaignRulePayload());
  assert.deepEqual(legacy, [
    "lead:client:evt",
    "client",
    "evt",
    "2026-10-21T21:00:00.000Z",
    "Ada Lovelace",
    "ada@example.com",
    "5550100",
  ]);
});

test("stored James Torrey shapes keep exact unmapped paths, false flags, and conflicts", () => {
  const cert = "https://cert.example/xx-secret";
  const rule = asMap(
    row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2, {
      state: { lifecycle_stage: "NEW", routing_status: "RECEIVED", lead_type: "VET" },
      time_to_completion_minutes: 99,
      trustedformCaptureStatus: "decoy-status",
      contact: {
        first_name: "Ada",
        last_name: "Lovelace",
        email: "ada@example.com",
        phone_e164: "+15555550100",
        state: "TX",
      },
      lead_details: {
        consumer_age: "47",
        coverage_amount: "$50,000",
        niche: { branch_of_service: "Army" },
      },
      routing: {
        source_intake: {
          lead_id: "lc-rule-1",
          source_lead_id_generated: false,
          submitted_at: "2026-10-21T20:59:00.000Z",
          sourceAttributes: {
            age: 99,
            best_time_to_call: "Evening",
            branch_of_service: "Navy",
            military_status: "Veteran",
            desired_coverage: "$100,000+",
            primary_reason: "Family",
            marital_status: "Married",
            sex: "Female",
          },
          compliance: {
            trustedformCaptureStatus: "decoy-status",
            time_to_completion_minutes: 99,
          },
          unmappedSourceFieldsJson: [
            { key: "is_partial_lead", value: false },
            { key: "is_verified_lead", value: false },
          ],
        },
      },
    }) ?? []
  );
  assert.equal(rule.state, "TX");
  assert.equal(rule.consumer_age, "47");
  assert.equal(rule.branch_of_service, "Army");
  assert.equal(rule.coverage_amount, "$50,000");
  assert.equal(rule.completion_minutes, "");
  assert.equal(rule.trustedform_status, "");
  assert.equal(rule.phone_verified, "");
  assert.equal(rule.email_verified, "");
  assert.equal(rule.beneficiary, "");
  assert.equal(rule.provider_lead_id, "lc-rule-1");
  assert.equal(JSON.stringify(rule).includes("decoy-status"), false);
  assert.equal(JSON.stringify(rule).includes("99"), false);

  const association = asMap(
    row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2, {
      state: { lifecycle_stage: "NEW", routing_status: "RECEIVED" },
      time_to_completion_minutes: 99,
      contact: {
        first_name: "Grace",
        last_name: "Hopper",
        email: "grace@example.com",
        phone_e164: "+15555550101",
        state: "VA",
      },
      lead_details: {
        consumer_age: "64",
        coverage_amount: "$250,000",
        beneficiary: "Spouse",
      },
      routing: {
        source_intake: {
          lead_id: "lc-page-9",
          source_lead_id_generated: false,
          submitted_at: "2026-10-21T20:10:00.000Z",
          sourceAttributes: {
            age: 70,
            desired_coverage: "$100,000",
            coverage_amount: "$10,000",
            branch_of_service: "Navy",
            beneficiary: "Child",
            phone_verified: false,
            email_verified: false,
          },
          compliance: {
            phone_verified: true,
            email_verified: true,
            trustedformCaptureStatus: "decoy-status",
          },
          unmappedSourceFieldsJson: [
            { key: "time_to_completion_minutes", value: 12 },
            { key: "trustedformCaptureStatus", value: "captured" },
            { key: "xxTrustedFormCertUrl", value: cert },
          ],
        },
      },
    }) ?? []
  );
  assert.equal(association.consumer_age, "64");
  assert.equal(association.coverage_amount, "$250,000");
  assert.equal(association.beneficiary, "Spouse");
  assert.equal(association.branch_of_service, "Navy");
  assert.equal(association.phone_verified, "false");
  assert.equal(association.email_verified, "false");
  assert.equal(association.completion_minutes, "12");
  assert.equal(association.trustedform_status, "captured");
  assert.equal(association.submitted_at, "2026-10-21T20:10:00.000Z");
  assert.equal(JSON.stringify(association).includes(cert), false);
  assert.equal(JSON.stringify(association).includes("decoy-status"), false);
  assert.equal(JSON.stringify(association).includes("99"), false);

  const blanks = asMap(
    row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V2, {
      state: { lifecycle_stage: "NEW" },
      contact: { first_name: "Grace", email: "grace@example.com" },
      lead_details: {
        consumer_age: "  ",
        coverage_amount: "",
        beneficiary: "",
        niche: { branch_of_service: " " },
      },
      routing: {
        source_intake: {
          submitted_at: "   ",
          sourceAttributes: {
            age: 64,
            desired_coverage: "",
            coverage_amount: "$10,000",
            branch_of_service: "Navy",
            beneficiary: "Child",
            phone_verified: false,
            email_verified: true,
          },
          unmappedSourceFieldsJson: [
            { key: "time_to_completion_minutes", value: "  " },
            { key: "trustedformCaptureStatus", value: "" },
          ],
        },
      },
    }) ?? []
  );
  assert.equal(blanks.state, "");
  assert.equal(blanks.consumer_age, "64");
  assert.equal(blanks.branch_of_service, "Navy");
  assert.equal(blanks.coverage_amount, "$10,000");
  assert.equal(blanks.beneficiary, "Child");
  assert.equal(blanks.submitted_at, "");
  assert.equal(blanks.completion_minutes, "");
  assert.equal(blanks.trustedform_status, "");
  assert.equal(blanks.phone_verified, "false");
  assert.equal(blanks.email_verified, "true");
  assert.equal(JSON.stringify(blanks).includes("[object Object]"), false);
});

const VET_WEB_FORM_PARENT = "go.lifeinsuranceforvets.com/learn-alex-gross";

function leadTypeOf(payload: Record<string, unknown>): string {
  const values = row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3, payload);
  const enriched = Object.fromEntries(COMPANY_SHEETS_V3_HEADER.map((key, index) => [key, values?.[index] ?? ""]));
  return enriched["Lead Type"] ?? "";
}

test("Vet Web Form parent URL fills a blank lead type and does not replace an explicit value", () => {
  assert.equal(
    leadTypeOf({
      state: {},
      routing: {
        product_type: "Final Expense",
        niche_key: "VET",
        source_intake: { parent_url_key: VET_WEB_FORM_PARENT, funnel_name: "UNKNOWN_ROUTE" },
      },
    }),
    "Vet Web Form"
  );
  assert.equal(
    leadTypeOf({
      state: { lead_type: "VET" },
      routing: { source_intake: { parent_url_key: VET_WEB_FORM_PARENT } },
    }),
    "VET"
  );
  assert.equal(
    leadTypeOf({
      state: { lead_type: "   " },
      routing: { source_intake: { parent_url_key: VET_WEB_FORM_PARENT } },
    }),
    "Vet Web Form"
  );
  assert.equal(
    leadTypeOf({
      routing: { source_intake: { parent_url_key: "go.example.test/other", funnel_name: "UNKNOWN_ROUTE" } },
    }),
    ""
  );
  assert.equal(
    leadTypeOf({
      routing: { product_type: "Final Expense", source_intake: { funnel_name: "UNKNOWN_ROUTE" } },
    }),
    "Final Expense"
  );
  assert.equal(
    leadTypeOf({
      state: {},
      routing: {
        niche_key: "mortgage_protection",
        source_association_niche: {
          status: "resolved",
          leadTypeLabel: "Mortgage Web Form",
        },
        source_intake: { parent_url_key: "go.themortgageprotectionadvisors.com/learn-mp-michael-panza" },
      },
    }),
    "Mortgage Web Form"
  );
  assert.equal(
    leadTypeOf({
      state: { lead_type: "NURSE" },
      routing: {
        source_association_niche: {
          status: "conflict",
          leadTypeLabel: "Mortgage Web Form",
        },
      },
    }),
    "NURSE"
  );
  assert.equal(
    leadTypeOf({
      state: { lead_type: "VET" },
      routing: {
        niche_key: "mortgage_protection",
        niche_label: "Mortgage Protection",
        source_association_niche: {
          status: "resolved",
          leadTypeLabel: "Mortgage Web Form",
        },
      },
    }),
    "VET"
  );
});

function savedDecision(status: "resolved" | "agreement" | "conflict" | "unresolved", key: string, label: string | null) {
  const classified = status === "resolved" || status === "agreement";
  return {
    version: 1,
    status,
    leadTypeKey: classified ? key : null,
    leadTypeLabel: classified ? label : null,
    binding: { kind: "confirmed_source_association", id: "sf_ray", leadTypeKey: key },
    evidence: {
      trustedKey: null,
      trustedAdapter: null,
      bindingKey: key,
      bypassedSourceLeadTypeKey: null,
    },
  };
}

function presented(payload: Record<string, unknown>, routingResultJson: unknown) {
  const input = {
    schemaVersion: COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3,
    stableRowId: "lead:ray:evt",
    clientAccountId: "ray",
    sourceLeadEventId: "evt",
    receivedAt: "2026-11-17T15:00:00.000Z",
    sourceLeadId: "provider-1",
    normalizedPayload: payload,
    routingResultJson,
    sheetsPresentation: true,
  };
  const values = companySheetsCampaignRowValues(input);
  assert.ok(values);
  const cells = Object.fromEntries(COMPANY_SHEETS_V3_HEADER.map((key, index) => [key, values[index] ?? ""]));
  return { cells, diagnostics: projectSheetsLeadType(input).diagnostics, input };
}

const RAY_PAYLOAD = {
  phone: "+12025550100",
  contact: { first_name: "Ray", last_name: "Rodriguez", email: "ray@example.test", state: "Florida" },
  state: { lead_type: "NURSE" },
  routing: {
    product_type: "Final Expense",
    niche_key: "NURSE",
    source_intake: {
      parent_url_key: VET_WEB_FORM_PARENT,
      submitted_at: "2026-11-17T14:00:00.000Z",
    },
  },
  lead_details: { date_of_birth: "1979-04-12", consumer_age: "47" },
};

test("a saved Vet Web Form decision is written exactly and ignores the live niche and parent URL", () => {
  const sheet = presented(RAY_PAYLOAD, {
    campaignLeadType: savedDecision("resolved", "vet_web_form", "Vet Web Form"),
  });
  assert.equal(sheet.cells["Lead Type"], "Vet Web Form");
  assert.equal(sheet.cells.Phone, "(202) 555-0100");
  assert.equal(sheet.cells.State, "Florida");
  assert.equal(sheet.cells.DOB, "1979-04-12");
  assert.equal(sheet.cells.Age, "47");
  assert.equal(sheet.diagnostics.length, 0);
});

test("nurse and trucker decisions stay with the event that saved them", () => {
  const nurse = presented(
    { ...RAY_PAYLOAD, phone: "2025550100" },
    { campaignLeadType: savedDecision("resolved", "nurse_web_form", "Nurse Web Form") }
  );
  const trucker = presented(
    { ...RAY_PAYLOAD, phone: "(202) 555-0100" },
    { campaignLeadType: savedDecision("agreement", "trucker_web_form", "Trucker Web Form") }
  );
  assert.equal(nurse.cells["Lead Type"], "Nurse Web Form");
  assert.equal(trucker.cells["Lead Type"], "Trucker Web Form");
  assert.equal(nurse.cells.Phone, trucker.cells.Phone);
  assert.equal(nurse.cells.Phone, "(202) 555-0100");
});

test("conflict and unresolved snapshots stay blank and a malformed snapshot does not use the legacy label", () => {
  const legacyPayload = {
    state: { lead_type: "VET" },
    routing: { source_intake: { parent_url_key: VET_WEB_FORM_PARENT }, product_type: "Final Expense" },
  };
  const conflict = presented(legacyPayload, {
    campaignLeadType: savedDecision("conflict", "vet_web_form", null),
  });
  const unresolved = presented(legacyPayload, {
    campaignLeadType: savedDecision("unresolved", "vet_web_form", null),
  });
  const malformed = presented(legacyPayload, { campaignLeadType: { hello: "world" } });
  const nullSnapshot = presented(legacyPayload, { campaignLeadType: null });
  const arraySnapshot = presented(legacyPayload, { campaignLeadType: ["vet_web_form"] });
  const historical = presented(legacyPayload, { matched: true });
  assert.equal(conflict.cells["Lead Type"], "");
  assert.deepEqual(conflict.diagnostics, [CAMPAIGN_LEAD_TYPE_CONFLICT_DIAGNOSTIC]);
  assert.equal(unresolved.cells["Lead Type"], "");
  assert.deepEqual(unresolved.diagnostics, [CAMPAIGN_LEAD_TYPE_UNRESOLVED_DIAGNOSTIC]);
  assert.equal(malformed.cells["Lead Type"], "");
  assert.deepEqual(malformed.diagnostics, [CAMPAIGN_LEAD_TYPE_MALFORMED_DIAGNOSTIC]);
  assert.equal(nullSnapshot.cells["Lead Type"], "");
  assert.deepEqual(nullSnapshot.diagnostics, [CAMPAIGN_LEAD_TYPE_MALFORMED_DIAGNOSTIC]);
  assert.equal(arraySnapshot.cells["Lead Type"], "");
  assert.deepEqual(arraySnapshot.diagnostics, [CAMPAIGN_LEAD_TYPE_MALFORMED_DIAGNOSTIC]);
  assert.equal(historical.cells["Lead Type"], "VET");
  assert.deepEqual(historical.diagnostics, []);
});

test("preview and append use the same Lead Type and phone cells", () => {
  const routingResultJson = { campaignLeadType: savedDecision("resolved", "vet_web_form", "Vet Web Form") };
  const lead = {
    stableRowId: "lead:ray:evt",
    clientAccountId: "ray",
    sourceLeadEventId: "evt",
    receivedAt: "2026-11-17T15:00:00.000Z",
    sourceLeadId: "provider-1",
    normalizedPayload: RAY_PAYLOAD,
    routingResultJson,
    sheetsPresentation: true,
  };
  const header = ["Lead Type", "Phone", "State"];
  const assignments: ColumnAssignment[] = [
    {
      sheetHeader: "Lead Type",
      columnIndex: 0,
      formula: false,
      decision: "mapped",
      explicit: true,
      transform: "passthrough",
      code: null,
      target: { kind: "v3_column", header: "Lead Type", sourceField: "lead_type" },
    },
    {
      sheetHeader: "Phone",
      columnIndex: 1,
      formula: false,
      decision: "mapped",
      explicit: true,
      transform: "passthrough",
      code: null,
      target: { kind: "v3_column", header: "Phone", sourceField: "phone" },
    },
    {
      sheetHeader: "State",
      columnIndex: 2,
      formula: false,
      decision: "mapped",
      explicit: true,
      transform: "passthrough",
      code: null,
      target: { kind: "v3_column", header: "State", sourceField: "state" },
    },
  ];
  const appended = customRowProjection(assignments, lead);
  const preview = explainDraftProjection(assignments, lead);
  assert.ok(appended);
  assert.ok(preview);
  assert.deepEqual(preview.sheet?.values, appended.values);
  assert.deepEqual(appended.values, ["Vet Web Form", "(202) 555-0100", "Florida"]);
  assert.equal(preview.warnings.some((warning) => warning.startsWith("campaign_lead_type_")), false);
  assert.equal(header.join(","), assignments.map((column) => column.sheetHeader).join(","));
});

test("historical DATE fills a sheets row and does not change the shared DOB projection", () => {
  const payload = {
    contact: { first_name: "Pat", last_name: "Example" },
    routing: {
      source_intake: {
        submitted_at: "2026-10-21T12:00:00.000Z",
        custom_fields: { DATE: "04/12/1979", date: "01/01/2000" },
        sourceAttributes: { date: "02/02/2001" },
      },
    },
  };
  const shared = projectCampaignDobAge({ normalizedPayload: payload, receivedAt: "2026-10-21T21:00:00.000Z" });
  assert.equal(shared.dateOfBirth, "");
  const plain = row(COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3, payload);
  assert.ok(plain);
  assert.equal(plain[COMPANY_SHEETS_V3_HEADER.indexOf("DOB")], "");
  const sheets = sheetsCampaignDobAge({
    stableRowId: "lead:client:evt",
    clientAccountId: "client",
    sourceLeadEventId: "evt",
    receivedAt: "2026-10-21T21:00:00.000Z",
    sourceLeadId: "provider-1",
    normalizedPayload: payload,
    sheetsPresentation: true,
  });
  assert.equal(sheets.dateOfBirth, "1979-04-12");
  assert.equal(sheets.age, "47");
  const question = sheetsCampaignDobAge({
    stableRowId: "lead:client:evt",
    clientAccountId: "client",
    sourceLeadEventId: "evt",
    receivedAt: "2026-10-21T21:00:00.000Z",
    sourceLeadId: "provider-1",
    normalizedPayload: {
      routing: {
        source_intake: {
          submitted_at: "2026-10-21T12:00:00.000Z",
          custom_questions: [{ key: "Date", value: "03/03/1990" }, { name: "DATE", answer: "04/12/1979" }],
        },
      },
    },
    sheetsPresentation: true,
  });
  assert.equal(question.dateOfBirth, "1979-04-12");
});

test("a v3 sheet without Lead Type is written in the live header order", () => {
  const input = {
    schemaVersion: COMPANY_SHEETS_CAMPAIGN_SCHEMA_VERSION_V3,
    stableRowId: "lead:client:evt",
    clientAccountId: "client",
    sourceLeadEventId: "evt",
    receivedAt: "2026-10-21T21:00:00.000Z",
    sourceLeadId: "provider-1",
    normalizedPayload: {
      contact: { first_name: "Pat", last_name: "Example", email: "pat@example.invalid", state: "FL" },
      routing: { source_intake: { submitted_at: "2026-10-21T12:00:00.000Z", sourceAttributes: { date_of_birth: "1979-04-12" } } },
    },
    routingResultJson: { campaignLeadType: savedDecision("resolved", "vet_web_form", "Vet Web Form") },
    sheetsPresentation: true,
  };
  const header = COMPANY_SHEETS_V3_HEADER.filter((cell) => cell !== "Lead Type");
  const values = companySheetsValuesForSheetHeader(input, header);
  assert.ok(values);
  assert.equal(values?.length, header.length);
  assert.equal(header.includes("Lead Type"), false);
  assert.equal(values?.[header.indexOf("DOB")], "1979-04-12");
  assert.equal(values?.includes("Vet Web Form"), false);
  assert.equal(companySheetsValuesForSheetHeader(input, header.filter((cell) => cell !== "DOB")), null);
  const withLeadType = companySheetsValuesForSheetHeader(input, [...COMPANY_SHEETS_V3_HEADER]);
  assert.equal(withLeadType?.[COMPANY_SHEETS_V3_HEADER.indexOf("Lead Type")], "Vet Web Form");
});
