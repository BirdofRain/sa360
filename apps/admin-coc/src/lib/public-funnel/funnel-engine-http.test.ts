import assert from "node:assert/strict";
import test from "node:test";

import {
  engineConfigFromEnv,
  getCurrent,
  goBack,
  startSession,
  submitAnswer,
  submitConsent,
} from "./funnel-engine-http.ts";
import { fakeEngine, TEST_KEY, TEST_TOKEN, viewFixture } from "./funnel-test-fixtures.ts";

const caller = { host: "fex-demo.localhost", ip: "203.0.113.9", userAgent: "UA/1" };
const startInput = { landingPath: "/funnel/default", query: {}, cookies: {} };

test("engine config requires a URL and a key of at least 32 characters", () => {
  assert.equal(engineConfigFromEnv({}), null);
  assert.equal(engineConfigFromEnv({ SA360_FUNNEL_ENGINE_URL: "http://127.0.0.1:3001", SA360_FUNNEL_ENGINE_KEY: "short" }), null);
  assert.equal(engineConfigFromEnv({ SA360_FUNNEL_ENGINE_URL: "ftp://x", SA360_FUNNEL_ENGINE_KEY: TEST_KEY }), null);
  assert.equal(engineConfigFromEnv({ SA360_FUNNEL_ENGINE_URL: "not a url", SA360_FUNNEL_ENGINE_KEY: TEST_KEY }), null);
  assert.deepEqual(engineConfigFromEnv({ SA360_FUNNEL_ENGINE_URL: "http://127.0.0.1:3001//", SA360_FUNNEL_ENGINE_KEY: TEST_KEY }), {
    baseUrl: "http://127.0.0.1:3001",
    key: TEST_KEY,
  });
});

test("requests carry the key, host, and session as headers, never in the URL or body", async () => {
  const { calls, fetchImpl } = fakeEngine(() => ({ status: 200, body: { view: viewFixture() } }));
  const config = { baseUrl: "http://engine.test", key: TEST_KEY, fetchImpl };
  await getCurrent(config, { ...caller, sessionToken: TEST_TOKEN });
  await submitAnswer(config, { ...caller, sessionToken: TEST_TOKEN }, { stepKey: "zip", revision: 0, value: "75001" });

  assert.equal(calls[0]!.url, "http://engine.test/internal/funnel/v1/sessions/current");
  assert.equal(calls[1]!.url, "http://engine.test/internal/funnel/v1/sessions/current/answers");
  for (const call of calls) {
    assert.equal(call.headers["x-sa360-funnel-key"], TEST_KEY);
    assert.equal(call.headers["x-sa360-funnel-host"], "fex-demo.localhost");
    assert.equal(call.headers["x-sa360-funnel-session"], TEST_TOKEN);
    assert.equal(call.headers["x-forwarded-for"], "203.0.113.9");
    assert.equal(call.url.includes(TEST_KEY) || call.url.includes(TEST_TOKEN), false);
    assert.equal(JSON.stringify(call.body ?? {}).includes(TEST_KEY), false);
  }
});

test("a created session returns its token; a malformed token fails closed", async () => {
  const ok = fakeEngine(() => ({ status: 201, body: { sessionToken: TEST_TOKEN, expiresAt: "2030-01-01T00:00:00.000Z", view: viewFixture() } }));
  const created = await startSession({ baseUrl: "http://e", key: TEST_KEY, fetchImpl: ok.fetchImpl }, caller, startInput);
  assert.equal(created.kind, "ok");
  assert.equal(created.kind === "ok" && created.sessionToken, TEST_TOKEN);

  const bad = fakeEngine(() => ({ status: 201, body: { sessionToken: "bad token;", view: viewFixture() } }));
  assert.deepEqual(await startSession({ baseUrl: "http://e", key: TEST_KEY, fetchImpl: bad.fetchImpl }, caller, startInput), {
    kind: "unavailable",
  });
});

test("a response containing private configuration is rejected, not rendered", async () => {
  const leaky = { ...viewFixture(), next: [{ when: {}, then: { goto: "age_range" } }] };
  const { fetchImpl } = fakeEngine(() => ({ status: 200, body: { view: leaky } }));
  assert.deepEqual(await getCurrent({ baseUrl: "http://e", key: TEST_KEY, fetchImpl }, caller), { kind: "unavailable" });
});

test("status mapping", async () => {
  const run = async (status: number, headers: Record<string, string> = {}, body: unknown = { view: viewFixture() }) => {
    const { fetchImpl } = fakeEngine(() => ({ status, body, headers }));
    return goBack({ baseUrl: "http://e", key: TEST_KEY, fetchImpl }, caller, { stepKey: "zip", revision: 0 });
  };
  assert.equal((await run(200)).kind, "ok");
  assert.equal((await run(409)).kind, "conflict");
  assert.equal((await run(422)).kind, "rejected");
  assert.equal((await run(410)).kind, "gone");
  assert.equal((await run(404)).kind, "not_found");
  assert.deepEqual(await run(429, { "retry-after": "12" }), { kind: "rate_limited", retryAfterSeconds: 12 });
  assert.deepEqual(await run(429, { "retry-after": "999999" }), { kind: "rate_limited", retryAfterSeconds: 3600 });
  assert.deepEqual(await run(429), { kind: "rate_limited", retryAfterSeconds: 30 });
  for (const status of [400, 401, 403, 500, 502, 503]) assert.deepEqual(await run(status), { kind: "unavailable" }, String(status));
});

test("transport failures, bad JSON, and oversized bodies fail closed", async () => {
  const config = (fetchImpl: typeof fetch) => ({ baseUrl: "http://e", key: TEST_KEY, fetchImpl });
  assert.deepEqual(await getCurrent(config(fakeEngine(() => new Error("ECONNREFUSED")).fetchImpl), caller), { kind: "unavailable" });
  assert.deepEqual(await getCurrent(config(fakeEngine(() => ({ status: 200, raw: "{not json" })).fetchImpl), caller), { kind: "unavailable" });
  assert.deepEqual(await getCurrent(config(fakeEngine(() => ({ status: 200, raw: "[]" })).fetchImpl), caller), { kind: "unavailable" });
  assert.deepEqual(await getCurrent(config(fakeEngine(() => ({ status: 200, raw: "x".repeat(70_000) })).fetchImpl), caller), {
    kind: "unavailable",
  });
});

test("consent and contact payloads are passed through unchanged in shape", async () => {
  const { calls, fetchImpl } = fakeEngine(() => ({ status: 200, body: { view: viewFixture({ status: "completed" }) } }));
  const config = { baseUrl: "http://e", key: TEST_KEY, fetchImpl };
  await submitConsent(config, caller, {
    stepKey: "consent",
    revision: 5,
    consent: { accepted: true, disclosureVersionKey: "v1", disclosureTextHash: "h" },
    honeypot: "",
  });
  await submitAnswer(config, caller, { stepKey: "contact", revision: 4, contact: { firstName: "A" } });
  assert.equal(calls[0]!.url.endsWith("/sessions/current/submit"), true);
  assert.deepEqual(Object.keys(calls[0]!.body as object).sort(), ["consent", "honeypot", "revision", "stepKey"]);
  assert.deepEqual(calls[1]!.body, { stepKey: "contact", revision: 4, contact: { firstName: "A" } });
});
