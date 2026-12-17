import assert from "node:assert/strict";
import test from "node:test";

import type { MetaPageTokenResolution } from "../../lib/meta-webhook.js";
import {
  historicalCanonicalLeadWhere,
  isMetaHistoricalLeadImportEnabled,
  isMetaHistoricalLeadRecoveryEnabled,
  META_HISTORICAL_IMPORT_ENV,
  META_HISTORICAL_LEAD_IMPORT_CONFIRMATION,
  META_HISTORICAL_RECOVERY_ENV,
} from "./meta-historical-lead-recovery.contract.js";
import { importHistoricalMetaLeads } from "./meta-historical-lead-import.service.js";
import {
  historicalReportContainsSecret,
  previewHistoricalMetaLeads,
  type MetaHistoricalRecoveryDeps,
} from "./meta-historical-lead-recovery.service.js";

const PAGE_A = "111111111111111";
const PAGE_B = "222222222222222";
const FORM_A = "333333333333333";
const TOKEN_A = "EAABPageAHistoricalTokenNotReal";
const TOKEN_B = "EAABPageBHistoricalTokenNotReal";
const SYSTEM = "EAABSystemHistoricalTokenNotReal";
const SECRET = "app-secret-historical-not-real";
const EMAIL = "historical.person@example.test";
const PHONE = "+15555550199";
const DISCLAIMER = "I agree to be called at this secret number";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function pageToken(token: string, pageId: string, kind: "page_access_token" | "system_user" = "page_access_token"): MetaPageTokenResolution {
  return {
    ok: true,
    accessToken: token,
    scope: "page_bound",
    source: "stored_page",
    credentialKind: kind,
    credentialId: `cred_${pageId}`,
    tokenFingerprint: `fp_${pageId.slice(-6)}`,
  };
}

function lead(id: string, created: string, formId = FORM_A) {
  return {
    id,
    created_time: created,
    ad_id: "555555555555555",
    ad_name: "Historical ad",
    adset_id: "666666666666666",
    adset_name: "Historical set",
    campaign_id: "777777777777777",
    campaign_name: "Historical campaign",
    form_id: formId,
    field_data: [
      { name: "email", values: [EMAIL] },
      { name: "phone_number", values: [PHONE] },
      { name: "full_name", values: ["Historical Person"] },
    ],
    custom_disclaimer_responses: [{ checkbox_key: "contact", is_checked: true, text: DISCLAIMER }],
    is_organic: false,
    platform: "fb",
  };
}

function baseDeps(fetchImpl: MetaHistoricalRecoveryDeps["fetchImpl"], extra: MetaHistoricalRecoveryDeps = {}): MetaHistoricalRecoveryDeps {
  return {
    fetchImpl,
    sleep: async () => {},
    getPageTokenConfigImpl: () => ({
      accessToken: null,
      accessTokenPageId: null,
      unboundPageTokenEnabled: false,
      appSecret: SECRET,
      graphApiVersion: "v25.0",
    }),
    resolvePageTokenImpl: async (pageId) => {
      if (pageId === PAGE_A) return pageToken(TOKEN_A, pageId);
      if (pageId === PAGE_B) return pageToken(TOKEN_B, pageId);
      return { ok: false, reason: "capture_not_allowlisted", diagnostic: `No grant for ${pageId}` };
    },
    findExistingByLeadgenIdsImpl: async () => new Map(),
    ...extra,
  };
}

test("historical recovery and import flags default off", () => {
  const savedRecovery = process.env[META_HISTORICAL_RECOVERY_ENV];
  const savedImport = process.env[META_HISTORICAL_IMPORT_ENV];
  delete process.env[META_HISTORICAL_RECOVERY_ENV];
  delete process.env[META_HISTORICAL_IMPORT_ENV];
  try {
    assert.equal(isMetaHistoricalLeadRecoveryEnabled(), false);
    assert.equal(isMetaHistoricalLeadImportEnabled(), false);
  } finally {
    if (savedRecovery === undefined) delete process.env[META_HISTORICAL_RECOVERY_ENV];
    else process.env[META_HISTORICAL_RECOVERY_ENV] = savedRecovery;
    if (savedImport === undefined) delete process.env[META_HISTORICAL_IMPORT_ENV];
    else process.env[META_HISTORICAL_IMPORT_ENV] = savedImport;
  }
});

test("preview does not call Graph when recovery is disabled", async () => {
  let called = false;
  const report = await previewHistoricalMetaLeads(
    { recoveryEnabled: false, pageIds: [PAGE_A] },
    baseDeps(async () => {
      called = true;
      return json({});
    })
  );
  assert.equal(report.ok, false);
  if (!report.ok) assert.equal(report.error, "recovery_disabled");
  assert.equal(called, false);
});

test("canonical identity lookup is leadgen id only", () => {
  const where = historicalCanonicalLeadWhere(["444444444444441"]);
  assert.deepEqual(Object.keys(where).sort(), ["sourceLeadId", "sourceProvider", "sourceSystem"]);
  assert.equal(JSON.stringify(where).includes("email"), false);
  assert.equal(JSON.stringify(where).includes("phone"), false);
});

test("form discovery continues past the legacy 400-form page cap and reads form leads", async () => {
  const urls: string[] = [];
  let formPage = 0;
  const report = await previewHistoricalMetaLeads(
    { recoveryEnabled: true, pageIds: [PAGE_A], graphPageSize: 1, maxGraphCalls: 30 },
    baseDeps(async (url, init) => {
      const href = String(url);
      urls.push(href);
      assert.equal(href.includes(TOKEN_A), false);
      assert.equal(href.includes("access_token="), false);
      const bearer = new Headers(init?.headers).get("authorization");
      assert.equal(bearer, `Bearer ${TOKEN_A}`);
      const path = new URL(href).pathname;
      if (path.endsWith("/leadgen_forms")) {
        formPage += 1;
        const formId = String(300000000000000 + formPage);
        const body: Record<string, unknown> = { data: [{ id: formId, name: `Form ${formPage}`, status: "ACTIVE" }] };
        if (formPage < 9) body.paging = { cursors: { after: `form-cursor-${formPage}` }, next: "https://graph.facebook.com/next?access_token=hidden" };
        return json(body);
      }
      assert.match(path, /\/leads$/);
      return json({ data: [] });
    })
  );
  assert.equal(report.ok, true);
  if (!report.ok) return;
  assert.equal(formPage, 9);
  assert.equal(report.formsDiscovered, 9);
  assert.equal(report.formsScanned, 9);
  assert.equal(report.scan.complete, true);
  assert.equal(report.importEligibility.importExecuted, false);
  assert.equal(report.writes.sourceLeadEventsCreated, 0);
  assert.equal(urls.some((url) => url.includes("/444444444444441")), false);
  assert.equal(historicalReportContainsSecret(report, TOKEN_A), false);
});

test("checkpoint resume continues the lead cursor without double counting", async () => {
  const seenCursors: Array<string | null> = [];
  const fetchImpl: MetaHistoricalRecoveryDeps["fetchImpl"] = async (url) => {
    const parsed = new URL(String(url));
    const path = parsed.pathname;
    if (path.endsWith("/leadgen_forms")) {
      return json({ data: [{ id: FORM_A, name: "Form A", status: "ACTIVE" }] });
    }
    const after = parsed.searchParams.get("after");
    seenCursors.push(after);
    if (!after) {
      return json({
        data: [lead("444444444444441", "2024-06-01T12:00:00+0000")],
        paging: { cursors: { after: "lead-2" }, next: "https://graph.facebook.com/v25.0/next?access_token=hidden" },
      });
    }
    return json({ data: [lead("444444444444442", "2024-06-02T12:00:00+0000")] });
  };
  const first = await previewHistoricalMetaLeads(
    { recoveryEnabled: true, pageIds: [PAGE_A], maxGraphCalls: 2, graphPageSize: 1 },
    baseDeps(fetchImpl)
  );
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.scan.complete, false);
  assert.equal(first.scan.reason, "graph_call_budget");
  assert.equal(first.counts.accessibleLeads, 1);
  assert.equal(first.counts.potentiallyRecoverable, 1);
  assert.equal(first.checkpoint.currentForm?.leadCursor, "lead-2");

  const second = await previewHistoricalMetaLeads(
    { recoveryEnabled: true, pageIds: [PAGE_A], maxGraphCalls: 5, checkpoint: first.checkpoint },
    baseDeps(fetchImpl)
  );
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.scan.complete, true);
  assert.equal(second.counts.accessibleLeads, 2);
  assert.equal(second.counts.potentiallyRecoverable, 2);
  assert.deepEqual(seenCursors, [null, "lead-2"]);
  assert.equal(historicalReportContainsSecret(second, EMAIL), false);
  assert.equal(historicalReportContainsSecret(second, PHONE), false);
  assert.equal(historicalReportContainsSecret(second, DISCLAIMER), false);
  assert.equal(historicalReportContainsSecret(second, "Historical Person"), false);
});

test("rate-limit responses retry and then count the lead", async () => {
  let leads = 0;
  let slept = 0;
  const report = await previewHistoricalMetaLeads(
    { recoveryEnabled: true, pageIds: [PAGE_A], maxRetries: 2 },
    baseDeps(
      async (url) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith("/leadgen_forms")) return json({ data: [{ id: FORM_A, name: "Form A", status: "ACTIVE" }] });
        leads += 1;
        if (leads === 1) return json({ error: { code: 4, message: `limit ${TOKEN_A}` } }, 400);
        return json({ data: [lead("444444444444441", "2024-06-01T12:00:00+0000")] });
      },
      { sleep: async () => { slept += 1; } }
    )
  );
  assert.equal(report.ok, true);
  if (!report.ok) return;
  assert.equal(slept, 1);
  assert.equal(report.counts.accessibleLeads, 1);
  assert.equal(report.counts.consentEvidencePresent, 1);
  assert.equal(report.scan.complete, true);
  assert.equal(historicalReportContainsSecret(report, TOKEN_A), false);
});

test("exhausted rate limits keep the cursor and do not mark the scan complete", async () => {
  const report = await previewHistoricalMetaLeads(
    { recoveryEnabled: true, pageIds: [PAGE_A], maxRetries: 0 },
    baseDeps(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/leadgen_forms")) return json({ data: [{ id: FORM_A, name: "Form A", status: "ACTIVE" }] });
      return json({ error: { code: 32, message: "page limit" } }, 400);
    })
  );
  assert.equal(report.ok, true);
  if (!report.ok) return;
  assert.equal(report.scan.complete, false);
  assert.equal(report.scan.reason, "rate_limited");
  assert.equal(report.counts.accessibleLeads, 0);
  assert.equal(report.formsScanned, 0);
  assert.equal(report.checkpoint.currentForm?.formId, FORM_A);
});

test("each Page uses only its own token, including a rejected system-user exchange", async () => {
  const bearers: string[] = [];
  const exchanged: string[] = [];
  const paths: string[] = [];
  const report = await previewHistoricalMetaLeads(
    { recoveryEnabled: true, pageIds: [PAGE_A, PAGE_B], maxGraphCalls: 20 },
    baseDeps(
      async (url, init) => {
        const href = String(url);
        paths.push(new URL(href).pathname);
        bearers.push(new Headers(init?.headers).get("authorization") ?? "");
        assert.equal(href.includes(TOKEN_A), false);
        assert.equal(href.includes(TOKEN_B), false);
        assert.equal(href.includes(SYSTEM), false);
        const path = new URL(href).pathname;
        if (path.includes(PAGE_B)) return json({ error: { code: 200, message: "should not be called" } }, 400);
        if (path.endsWith("/leadgen_forms")) return json({ data: [{ id: FORM_A, name: "A", status: "ACTIVE" }] });
        return json({ data: [lead("444444444444441", "2024-06-01T12:00:00+0000")] });
      },
      {
        resolvePageTokenImpl: async (pageId) => {
          if (pageId === PAGE_A) return pageToken(TOKEN_A, PAGE_A);
          return pageToken(SYSTEM, PAGE_B, "system_user");
        },
        exchangeSystemUserPageTokenImpl: async (exchangeInput) => {
          exchanged.push(exchangeInput.pageId);
          return {
            ok: true,
            pageId: PAGE_A,
            accessToken: TOKEN_A,
          };
        },
      }
    )
  );
  assert.equal(report.ok, true);
  if (!report.ok) return;
  assert.deepEqual(exchanged, [PAGE_B]);
  assert.equal(paths.some((path) => path.includes(PAGE_B)), false);
  assert.equal(bearers.every((bearer) => bearer === `Bearer ${TOKEN_A}`), true);
  assert.equal(report.counts.permissionFailures >= 1, true);
  assert.equal(report.counts.accessibleLeads, 1);
  assert.equal(historicalReportContainsSecret(report, SYSTEM), false);
  assert.equal(historicalReportContainsSecret(report, TOKEN_B), false);
});

test("existing canonical ids are not recoverable, and date filters stay local", async () => {
  const report = await previewHistoricalMetaLeads(
    {
      recoveryEnabled: true,
      pageIds: [PAGE_A],
      createdAfter: "2024-06-01T00:00:00.000Z",
      createdBefore: "2024-07-01T00:00:00.000Z",
    },
    baseDeps(async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname.endsWith("/leadgen_forms")) {
        return json({ data: [{ id: FORM_A, name: "A", status: "ACTIVE" }] });
      }
      const filtering = parsed.searchParams.get("filtering") ?? "";
      assert.match(filtering, /GREATER_THAN_OR_EQUAL/);
      assert.match(filtering, /LESS_THAN/);
      assert.match(filtering, /time_created/);
      return json({
        data: [
          lead("444444444444441", "2024-06-15T00:00:00+0000"),
          lead("444444444444442", "2023-01-01T00:00:00+0000"),
          { id: "444444444444443", form_id: FORM_A, field_data: [] },
        ],
      });
    }, {
      findExistingByLeadgenIdsImpl: async (ids) => {
        assert.deepEqual(ids, ["444444444444441", "444444444444442", "444444444444443"]);
        return new Map([["444444444444441", "zapier"]]);
      },
    })
  );
  assert.equal(report.ok, true);
  if (!report.ok) return;
  assert.equal(report.counts.existingZapier, 1);
  assert.equal(report.counts.existingCanonicalIds, 1);
  assert.equal(report.counts.importSkippedExisting, 0);
  assert.equal(report.counts.potentiallyRecoverable, 0);
  assert.equal(report.counts.outsideDateRange, 1);
  assert.equal(report.counts.missingCreatedTime, 1);
  assert.equal(report.observedCreatedTimeRange.earliest, "2023-01-01T00:00:00.000Z");
  assert.equal(report.observedCreatedTimeRange.latest, "2024-06-15T00:00:00.000Z");
});

test("a Graph filter rejection falls back to the local date check", async () => {
  let leads = 0;
  const report = await previewHistoricalMetaLeads(
    {
      recoveryEnabled: true,
      pageIds: [PAGE_A],
      createdAfter: "2024-06-01T00:00:00.000Z",
      createdBefore: "2024-07-01T00:00:00.000Z",
    },
    baseDeps(async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname.endsWith("/leadgen_forms")) return json({ data: [{ id: FORM_A, name: "A", status: "ACTIVE" }] });
      leads += 1;
      if (leads === 1) return json({ error: { code: 100, message: "filtering is not supported" } }, 400);
      assert.equal(parsed.searchParams.get("filtering"), null);
      return json({ data: [lead("444444444444441", "2024-06-15T00:00:00+0000")] });
    })
  );
  assert.equal(report.ok, true);
  if (!report.ok) return;
  assert.equal(report.scan.dateFilterMode, "client");
  assert.equal(report.counts.importEligible, 1);
});

test("permission failures on a form are counted and do not use another Page token", async () => {
  const report = await previewHistoricalMetaLeads(
    { recoveryEnabled: true, pageIds: [PAGE_A] },
    baseDeps(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/leadgen_forms")) return json({ data: [{ id: FORM_A, name: "A", status: "ACTIVE" }] });
      return json({ error: { code: 200, message: `permission ${TOKEN_A}` } }, 400);
    })
  );
  assert.equal(report.ok, true);
  if (!report.ok) return;
  assert.equal(report.counts.inaccessibleForms, 1);
  assert.equal(report.inaccessibleForms[0]?.graphCode, "200");
  assert.equal(report.scan.complete, true);
  assert.equal(historicalReportContainsSecret(report, TOKEN_A), false);
});

test("a checkpoint from another scope is rejected before Graph", async () => {
  let called = false;
  const report = await previewHistoricalMetaLeads(
    {
      recoveryEnabled: true,
      pageIds: [PAGE_A],
      checkpoint: { version: 1, scopeKey: "different-scope", pageIds: [PAGE_A] },
    },
    baseDeps(async () => {
      called = true;
      return json({});
    })
  );
  assert.equal(report.ok, false);
  if (!report.ok) assert.equal(report.error, "checkpoint_scope_mismatch");
  assert.equal(called, false);
});

test("import stays closed without its flag or confirmation, and lead capture runs concurrently", async () => {
  const fetchImpl: MetaHistoricalRecoveryDeps["fetchImpl"] = async () => {
    throw new Error("graph should not be called");
  };
  const disabled = await importHistoricalMetaLeads(
    { recoveryEnabled: true, importEnabled: false, pageIds: [PAGE_A], confirmation: META_HISTORICAL_LEAD_IMPORT_CONFIRMATION },
    baseDeps(fetchImpl)
  );
  assert.equal(disabled.ok, false);
  if (!disabled.ok) assert.equal(disabled.error, "import_disabled");

  const unconfirmed = await importHistoricalMetaLeads(
    { recoveryEnabled: true, importEnabled: true, pageIds: [PAGE_A], confirmation: "no" },
    baseDeps(fetchImpl)
  );
  assert.equal(unconfirmed.ok, false);
  if (!unconfirmed.ok) assert.equal(unconfirmed.error, "confirmation_required");

  let active = 0;
  let maxActive = 0;
  const seen: string[] = [];
  const imported = await importHistoricalMetaLeads(
    {
      recoveryEnabled: true,
      importEnabled: true,
      confirmation: META_HISTORICAL_LEAD_IMPORT_CONFIRMATION,
      pageIds: [PAGE_A],
      concurrency: 4,
      graphPageSize: 8,
    },
    baseDeps(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/leadgen_forms")) return json({ data: [{ id: FORM_A, name: "A", status: "ACTIVE" }] });
      return json({
        data: Array.from({ length: 8 }, (_, index) => lead(`44444444444444${index}`, "2024-06-01T12:00:00+0000")),
      });
    }, {
      captureLeadImpl: async (candidate) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        seen.push(candidate.leadgenId);
        assert.equal(candidate.graphLead.field_data !== undefined, true);
        return { action: "imported", sourceEventId: `evt_${candidate.leadgenId}` };
      },
    })
  );
  assert.equal(imported.ok, true);
  if (!imported.ok) return;
  assert.equal(imported.importEligibility.importExecuted, true);
  assert.equal(imported.counts.imported, 8);
  assert.equal(seen.length, 8);
  assert.equal(maxActive >= 2, true);
  assert.equal(imported.writes.deliveryJobsEnqueued, 0);
  assert.equal(imported.writes.clientsCreated, 0);
  assert.equal(historicalReportContainsSecret(imported, EMAIL), false);
});
