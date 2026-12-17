import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFixtureGraphLead,
  buildMetaAppSecretProof,
  classifyMetaGraphResult,
  describeMetaGraphFailure,
  fetchMetaLeadDetails,
  isRetryableMetaGraphOutcome,
  mapMetaLeadToFacebookFields,
  readMetaGraphError,
  META_GRAPH_FETCH_TIMEOUT_MS,
} from "./meta-lead-graph.service.js";
import type { MetaWebhookConfig } from "../../lib/meta-webhook.js";

test("classifyMetaGraphResult maps 200 lead bodies to success", () => {
  assert.equal(
    classifyMetaGraphResult({ ok: true, status: 200, body: { id: "lead_1", field_data: [] } }),
    "success"
  );
});

test("classifyMetaGraphResult maps 429 and 5xx and network to retryable", () => {
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 429, body: {} }),
    "retryable_failure"
  );
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 500, body: {} }),
    "retryable_failure"
  );
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 0, body: { error: "network_error" } }),
    "retryable_failure"
  );
  assert.equal(isRetryableMetaGraphOutcome("retryable_failure"), true);
});

test("classifyMetaGraphResult maps auth, not found, malformed, and 4xx as terminal", () => {
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 401, body: { error: { code: 190 } } }),
    "auth_failure"
  );
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 403, body: {} }),
    "auth_failure"
  );
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 404, body: {} }),
    "not_found"
  );
  assert.equal(
    classifyMetaGraphResult({ ok: true, status: 200, body: { error: "weird" } }),
    "malformed"
  );
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 400, body: { error: { code: 100 } } }),
    "not_found"
  );
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 418, body: { error: "teapot" } }),
    "non_retryable_failure"
  );
  assert.equal(isRetryableMetaGraphOutcome("auth_failure"), false);
  assert.equal(isRetryableMetaGraphOutcome("not_found"), false);
  assert.equal(isRetryableMetaGraphOutcome("malformed"), false);
});

test("Graph rate limits and transient faults arrive as HTTP 400 and are retryable", () => {
  for (const code of [1, 2, 4, 17, 32, 613, 80000, 80014]) {
    assert.equal(
      classifyMetaGraphResult({ ok: false, status: 400, body: { error: { code, type: "OAuthException" } } }),
      "retryable_failure",
      `code ${code}`
    );
  }
  assert.equal(
    classifyMetaGraphResult({
      ok: false,
      status: 400,
      body: { error: { code: 2, is_transient: true, message: "Please retry your request later." } },
    }),
    "retryable_failure"
  );
  // is_transient wins even on a code that would otherwise be terminal.
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 400, body: { error: { code: 100, is_transient: true } } }),
    "retryable_failure"
  );
});

test("Graph permission errors (10, 200-299) and OAuth 102/190 are auth failures", () => {
  for (const code of [10, 200, 230, 299, 102, 190]) {
    assert.equal(
      classifyMetaGraphResult({ ok: false, status: 400, body: { error: { code } } }),
      "auth_failure",
      `code ${code}`
    );
  }
  assert.equal(
    classifyMetaGraphResult({ ok: false, status: 400, body: { error: { type: "OAuthException" } } }),
    "auth_failure"
  );
});

test("describeMetaGraphFailure is operator-actionable and never includes a token", () => {
  const auth = describeMetaGraphFailure({
    outcome: "auth_failure",
    status: 400,
    leadgenId: "900000000000001",
    body: { error: { code: 190, error_subcode: 463, message: "Session has expired", type: "OAuthException" } },
  });
  assert.match(auth, /190\/463/);
  assert.match(auth, /leads_retrieval/);
  assert.match(auth, /requeue/i);
  const rl = describeMetaGraphFailure({
    outcome: "retryable_failure",
    status: 400,
    leadgenId: "900000000000001",
    body: { error: { code: 4, message: "Application request limit reached" } },
  });
  assert.match(rl, /retry/i);
  assert.match(rl, /no operator action/i);
  const token = describeMetaGraphFailure({ outcome: "token_unavailable", status: 0, leadgenId: "1", body: null });
  assert.match(token, /META_PAGE_ACCESS_TOKEN/);
  for (const text of [auth, rl, token]) assert.doesNotMatch(text, /access_token=|EAA[A-Za-z0-9]/);
  // Long Graph messages are truncated for storage.
  const detail = readMetaGraphError({ error: { code: 1, message: "x".repeat(500) } });
  assert.equal(detail?.message?.length, 200);
});

test("appsecret_proof is HMAC-SHA256(token, app secret) and derived per call", () => {
  const proof = buildMetaAppSecretProof("tok", "secret");
  assert.match(proof, /^[0-9a-f]{64}$/);
  assert.equal(proof, buildMetaAppSecretProof("tok", "secret"));
  assert.notEqual(proof, buildMetaAppSecretProof("tok2", "secret"));
});

test("Graph fetch timeout is below the default BullMQ stall interval", () => {
  assert.equal(META_GRAPH_FETCH_TIMEOUT_MS, 25_000);
  assert.equal(META_GRAPH_FETCH_TIMEOUT_MS < 30_000, true);
});

const LEAD_FIELDS_WITHOUT_FORM_NAME = [
  "id",
  "created_time",
  "ad_id",
  "ad_name",
  "adset_id",
  "adset_name",
  "campaign_id",
  "campaign_name",
  "form_id",
  "platform",
  "field_data",
];

test("fetchMetaLeadDetails omits form_name and still requests the remaining lead fields", async () => {
  const leadgenId = "900000000000001";
  const pageId = "900000000000101";
  const formId = "900000000000201";
  const createdTime = "2026-01-15T12:00:00+0000";
  const accessToken = "page-token-test";
  const appSecret = "app-secret-test";
  const graphBody = {
    id: leadgenId,
    created_time: createdTime,
    ad_id: "ad_1",
    ad_name: "Ad",
    adset_id: "adset_1",
    adset_name: "Ad set",
    campaign_id: "camp_1",
    campaign_name: "Campaign",
    form_id: formId,
    platform: "fb",
    field_data: [
      { name: "first_name", values: ["Ada"] },
      { name: "last_name", values: ["Lovelace"] },
      { name: "email", values: ["ada@example.test"] },
      { name: "phone_number", values: ["+15555550100"] },
    ],
  };
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    requestedUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return new Response(JSON.stringify(graphBody), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const config = {
      verifyToken: null,
      appSecret,
      accessToken,
      accessTokenPageId: null,
      unboundPageTokenEnabled: false,
      graphApiVersion: "v22.0",
      masterClientAccountId: null,
      directIntakeEnabled: true,
      intakeEnabled: true,
      graphFetchEnabled: true,
      routingEnabled: false,
      fixtureEnabled: false,
    } satisfies MetaWebhookConfig;
    const result = await fetchMetaLeadDetails(leadgenId, config);
    const url = new URL(requestedUrl);
    const fields = (url.searchParams.get("fields") ?? "").split(",").filter(Boolean);
    assert.equal(url.origin + url.pathname, `https://graph.facebook.com/v22.0/${leadgenId}`);
    assert.deepEqual(fields, LEAD_FIELDS_WITHOUT_FORM_NAME);
    assert.equal(fields.includes("form_name"), false);
    assert.equal(url.searchParams.get("access_token"), accessToken);
    assert.equal(url.searchParams.get("appsecret_proof"), buildMetaAppSecretProof(accessToken, appSecret));
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    const mapped = mapMetaLeadToFacebookFields(result.body ?? {}, {
      leadgenId,
      pageId,
      formId: "envelope-form-should-not-win",
    });
    assert.equal(mapped.formId, formId);
    assert.equal(mapped.createdTime, createdTime);
    assert.equal(mapped.formName, undefined);
    assert.equal(mapped.leadgenId, leadgenId);
    assert.equal(mapped.pageId, pageId);
    assert.equal(mapped.adId, "ad_1");
    assert.equal(mapped.campaignId, "camp_1");
    assert.equal(mapped.platform, "fb");
    assert.equal(mapped.firstName, "Ada");
    assert.equal(mapped.lastName, "Lovelace");
    assert.equal(mapped.email, "ada@example.test");
    assert.equal(mapped.phone, "+15555550100");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("buildFixtureGraphLead never includes an access token", () => {
  const body = buildFixtureGraphLead("lead_fix", {
    leadgenId: "lead_fix",
    firstName: "Jane",
    email: "jane@example.test",
    campaignId: "camp_1",
  });
  assert.equal(body.id, "lead_fix");
  assert.equal(JSON.stringify(body).includes("access_token"), false);
});
