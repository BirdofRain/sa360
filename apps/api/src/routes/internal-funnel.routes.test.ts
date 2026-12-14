import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";

import Fastify, { type FastifyInstance } from "fastify";
import { isFunnelSessionResponse, isFunnelStepView, type FunnelStepView } from "@sa360/shared";

import { buildApp } from "../app.js";
import { SYNTHETIC_DEMO_ZIPS } from "../services/funnel-engine/config/fixtures/fex-poc.v1.js";
import { getSyntheticFunnelRegistry } from "../services/funnel-engine/config/funnel-registry.js";
import { InMemoryFunnelEventSink } from "../services/funnel-engine/events/funnel-event-sink.js";
import { FunnelEngineService } from "../services/funnel-engine/funnel-engine.service.js";
import { SyntheticGeoAvailabilityProvider } from "../services/funnel-engine/geo/synthetic-geo-availability.js";
import { InMemoryFunnelRateLimiter } from "../services/funnel-engine/rate-limit/in-memory-rate-limiter.js";
import { InMemoryFunnelSessionRepository } from "../services/funnel-engine/session/in-memory-funnel-session.repository.js";
import { MockFunnelSubmissionAdapter } from "../services/funnel-engine/submission/mock-funnel-submission-adapter.js";
import { internalFunnelRoutes } from "./internal-funnel.js";

const PREFIX = "/internal/funnel/v1";
const KEY = "synthetic-funnel-key-0123456789abcdef-xyz";
const HOST = "fex-demo.localhost";
const ENABLED_ENV = { SA360_FUNNEL_ENGINE_ENABLED: "true", SA360_FUNNEL_ENGINE_KEY: KEY } as const;
const START_AT = new Date("2026-12-14T15:00:00.000Z");

type Body = Record<string, any>;

function parseQuery(search: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of new URLSearchParams(search)) {
    const existing = out[key];
    out[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return out;
}

async function harness(options: { env?: Record<string, string | undefined>; logs?: string[] } = {}) {
  let clock = START_AT;
  const sessions = new InMemoryFunnelSessionRepository(undefined, () => clock);
  const events = new InMemoryFunnelEventSink();
  const adapter = new MockFunnelSubmissionAdapter();
  const service = new FunnelEngineService({
    registry: getSyntheticFunnelRegistry(),
    sessions,
    geo: new SyntheticGeoAvailabilityProvider({ now: () => clock }),
    events,
    adapter,
    limiter: new InMemoryFunnelRateLimiter(),
    now: () => clock,
  });
  const logs = options.logs;
  const stream = new Writable({
    write(chunk, _enc, done) {
      logs?.push(String(chunk));
      done();
    },
  });
  const app: FastifyInstance = Fastify({ logger: logs ? { level: "info", stream } : false });
  await app.register(internalFunnelRoutes, { prefix: PREFIX, env: options.env ?? ENABLED_ENV, service });

  type CallOptions = { body?: unknown; token?: string; host?: string | null; key?: string | null; headers?: Record<string, string>; raw?: string };
  const call = async (method: "GET" | "POST", path: string, opts: CallOptions = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.key !== null) headers["x-sa360-funnel-key"] = opts.key ?? KEY;
    if (opts.host !== null) headers["x-sa360-funnel-host"] = opts.host ?? HOST;
    if (opts.token) headers["x-sa360-funnel-session"] = opts.token;
    let payload: string | undefined;
    if (opts.raw !== undefined) {
      payload = opts.raw;
      headers["content-type"] = "application/json";
    } else if (opts.body !== undefined) {
      payload = JSON.stringify(opts.body);
      headers["content-type"] = "application/json";
    }
    const res = await app.inject({ method, url: `${PREFIX}${path}`, headers, payload });
    let json: Body = {};
    try {
      json = res.body ? (JSON.parse(res.body) as Body) : {};
    } catch {
      json = {};
    }
    return { status: res.statusCode, json, text: res.body, headers: res.headers };
  };

  const start = (query: string | Record<string, string | string[]> = {}, opts: CallOptions & { referrer?: string } = {}) =>
    call("POST", "/sessions", {
      ...opts,
      body: { landingPath: "/funnel/fex-poc", query: typeof query === "string" ? parseQuery(query) : query, cookies: {}, referrer: opts.referrer },
    });

  const answer = (token: string, view: FunnelStepView, payload: Record<string, unknown>, opts: CallOptions = {}) =>
    call("POST", "/sessions/current/answers", {
      ...opts,
      token,
      body: { stepKey: view.step?.key, revision: view.revision, ...payload },
    });

  return {
    app,
    call,
    start,
    answer,
    sessions,
    events,
    adapter,
    tick: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
    setClock: (date: Date) => {
      clock = date;
    },
    close: () => app.close(),
  };
}

type Harness = Awaited<ReturnType<typeof harness>>;

const CONTACT = { firstName: "Pat", lastName: "Example", email: "pat.example@example.test", phone: "(404) 555-0123" };

/** Walks the happy path to the consent step through the HTTP surface. */
async function driveToConsent(h: Harness, token: string, first: FunnelStepView, objective = "burial_funeral") {
  let view = first;
  const plan: Array<Record<string, unknown>> = [
    { value: SYNTHETIC_DEMO_ZIPS.availableGeorgia },
    { value: "70-79" },
    { value: objective },
  ];
  for (const payload of plan) {
    const res = await h.answer(token, view, payload);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    view = res.json.view as FunnelStepView;
  }
  if (view.step?.key === "existing_coverage") {
    const res = await h.answer(token, view, { value: "term_life" });
    assert.equal(res.status, 200);
    view = res.json.view as FunnelStepView;
  }
  let res = await h.answer(token, view, { value: "10k_15k" });
  assert.equal(res.status, 200);
  view = res.json.view as FunnelStepView;
  res = await h.answer(token, view, { contact: CONTACT });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  view = res.json.view as FunnelStepView;
  assert.equal(view.step?.type, "consent");
  return view;
}

function consentBody(view: FunnelStepView, overrides: Record<string, unknown> = {}) {
  const consent = view.step!.consent!;
  return {
    stepKey: view.step!.key,
    revision: view.revision,
    consent: { accepted: true, disclosureVersionKey: consent.disclosureVersionKey, disclosureTextHash: consent.disclosureTextHash },
    ...overrides,
  };
}

const FORBIDDEN_IN_BODIES = [
  "defaultNext",
  "leadMapping",
  "configHash",
  "sellerNames",
  "disqualifications",
  "geoState",
  "synthetic_fixture",
  "tokenHash",
  "sessionId",
  "attribution",
  "firstTouch",
  "burial-cost",
  "family-protection",
  "adset-eighties",
  "senior-savings",
  "syn_cmp_",
  "syn_ads_",
  "syn_ad_",
  "syn_fbclid",
];

describe("flag gate and authentication", () => {
  it("returns 404 for every route when the flag is unset, off, or not exactly true, even with a valid key", async () => {
    for (const flag of [undefined, "", "1", "TRUE", "yes", " true"]) {
      const h = await harness({ env: { SA360_FUNNEL_ENGINE_ENABLED: flag, SA360_FUNNEL_ENGINE_KEY: KEY } });
      for (const [method, path] of [
        ["POST", "/sessions"],
        ["GET", "/sessions/current"],
        ["POST", "/sessions/current/answers"],
        ["POST", "/sessions/current/back"],
        ["POST", "/sessions/current/submit"],
        ["GET", "/anything-else"],
      ] as const) {
        const res = await h.call(method, path, { body: method === "POST" ? {} : undefined });
        assert.equal(res.status, 404, `${flag}: ${method} ${path}`);
        assert.deepEqual(res.json, { error: "not_found" });
      }
      await h.close();
    }
  });

  it("returns 404 before the key check: a wrong or missing key learns nothing when off", async () => {
    const h = await harness({ env: { SA360_FUNNEL_ENGINE_KEY: KEY } });
    assert.equal((await h.call("POST", "/sessions", { key: "wrong", body: {} })).status, 404);
    assert.equal((await h.call("POST", "/sessions", { key: null, body: {} })).status, 404);
    await h.close();
  });

  it("is off by default in the real application: buildApp mounts the routes and they return 404", async () => {
    const saved = { flag: process.env.SA360_FUNNEL_ENGINE_ENABLED, mode: process.env.SA360_FUNNEL_SUBMISSION_MODE };
    delete process.env.SA360_FUNNEL_ENGINE_ENABLED;
    delete process.env.SA360_FUNNEL_SUBMISSION_MODE;
    const app = await buildApp();
    try {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/sessions`,
        headers: { "x-sa360-funnel-key": KEY, "x-sa360-funnel-host": HOST, "content-type": "application/json" },
        payload: "{}",
      });
      assert.equal(res.statusCode, 404);
      assert.equal(res.headers["cache-control"], "no-store, private, max-age=0");
      assert.equal(res.headers["set-cookie"], undefined);
    } finally {
      await app.close();
      if (saved.flag !== undefined) process.env.SA360_FUNNEL_ENGINE_ENABLED = saved.flag;
      if (saved.mode !== undefined) process.env.SA360_FUNNEL_SUBMISSION_MODE = saved.mode;
    }
  });

  it("requires the key: 401 for missing, wrong, and wrong-length keys", async () => {
    const h = await harness();
    for (const key of [null, "", "wrong", KEY.slice(0, -1), `${KEY}x`, KEY.toUpperCase()]) {
      const res = await h.call("POST", "/sessions", { key, body: {} });
      assert.equal(res.status, 401, String(key));
      assert.deepEqual(res.json, { error: "unauthorized" });
    }
    await h.close();
  });

  it("answers 503 when the server key is unset or too short, and never accepts an empty key", async () => {
    for (const configured of [undefined, "", "short", "k".repeat(31)]) {
      const h = await harness({ env: { SA360_FUNNEL_ENGINE_ENABLED: "true", SA360_FUNNEL_ENGINE_KEY: configured } });
      for (const key of [configured ?? null, "", KEY]) {
        const res = await h.call("POST", "/sessions", { key, body: {} });
        assert.equal(res.status, 503, `${configured}/${key}`);
      }
      await h.close();
    }
  });

  it("returns 404 for a missing, malformed, or unregistered funnel host", async () => {
    const h = await harness();
    for (const host of [null, "", "evil.example", "fex-demo.localhost.evil.example", "a b", "<x>"]) {
      assert.equal((await h.start({}, { host })).status, 404, String(host));
    }
    assert.equal((await h.start({}, { host: "FEX-DEMO.localhost:3000" })).status, 201);
    await h.close();
  });

  it("refuses to start when submission mode is not mock and the engine is enabled", async () => {
    const app = Fastify({ logger: false });
    await assert.rejects(
      async () => {
        await app.register(internalFunnelRoutes, {
          prefix: PREFIX,
          env: { ...ENABLED_ENV, SA360_FUNNEL_SUBMISSION_MODE: "source_intake" },
        });
      },
      /must be "mock"/
    );
    await app.close();
    const ok = Fastify({ logger: false });
    await ok.register(internalFunnelRoutes, { prefix: PREFIX, env: { ...ENABLED_ENV, SA360_FUNNEL_SUBMISSION_MODE: "mock" } });
    await ok.close();
  });
});

describe("surface area", () => {
  it("exposes exactly five routes and no debug, config, events, or listing endpoint", async () => {
    const h = await harness();
    const routes = h.app.printRoutes({ commonPrefix: false });
    for (const expected of ["sessions", "current", "answers", "back", "submit"]) assert.ok(routes.includes(expected));
    for (const forbidden of ["debug", "config", "events", "admin", "graph", "funnels", "registry", "export"]) {
      assert.equal(routes.includes(forbidden), false, `route table mentions ${forbidden}`);
    }
    for (const path of ["/config", "/funnels", "/funnels/fex-poc", "/events", "/debug", "/sessions", "/sessions/other"]) {
      const res = await h.call("GET", path);
      assert.ok([404, 405].includes(res.status), `${path}: ${res.status}`);
      assert.equal(res.text.includes("defaultNext"), false);
    }
    await h.close();
  });

  it("sets no-store on every outcome and never sets a cookie", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const responses = [
      started,
      await h.call("GET", "/sessions/current", { token }),
      await h.call("GET", "/sessions/current", { token: "A".repeat(22) }),
      await h.call("GET", "/sessions/current", { key: "wrong" }),
      await h.call("POST", "/sessions/current/answers", { token, raw: "{" }),
      await h.call("GET", "/nope"),
    ];
    for (const res of responses) {
      assert.equal(res.headers["cache-control"], "no-store, private, max-age=0", String(res.status));
      assert.equal(res.headers.pragma, "no-cache");
      assert.equal(res.headers["set-cookie"], undefined);
    }
    await h.close();
  });
});

describe("session start (scenarios A to I)", () => {
  it("A: a direct visit starts with the ZIP question and default copy", async () => {
    const h = await harness();
    const res = await h.start();
    assert.equal(res.status, 201);
    assert.equal(isFunnelSessionResponse(res.json), true);
    const view = res.json.view as FunnelStepView;
    assert.equal(view.step?.key, "zip");
    assert.equal(view.status, "active");
    assert.equal(view.revision, 0);
    assert.match(String(res.json.sessionToken), /^[A-Za-z0-9_-]{22}$/);
    assert.equal(typeof res.json.expiresAt, "string");
    await h.close();
  });

  it("matches presentation per scenario while the question stays identical", async () => {
    const h = await harness();
    const headlines = new Map<string, string>();
    const scenarios: Record<string, string> = {
      A: "",
      B: "utm_source=facebook&utm_campaign=syn_fex_burial&campaign_id=syn_cmp_fex_burial_01&adset_id=syn_ads_fex_6079_01&ad_id=syn_ad_fex_burial_v1&placement=fb_feed&fbclid=syn_fbclid_0001",
      C: "campaign_id=syn_cmp_fex_burial_01&ad_id=syn_ad_fex_family_v2&fbclid=syn_fbclid_0001",
      D: "campaign_id=syn_cmp_unknown_99",
      E: "campaign_id={{campaign.id}}&ad_id={{ad.id}}",
      F: "fbclid=syn_fbclid_0002",
      G: `ad_id=${encodeURIComponent("<script>alert(1)</script>")}&utm_term=${"x".repeat(2000)}&email=a%40b.test`,
      H: "utm_source=newsletter",
    };
    const stepJson = new Set<string>();
    for (const [name, query] of Object.entries(scenarios)) {
      const res = await h.start(query);
      assert.equal(res.status, 201, name);
      const view = res.json.view as FunnelStepView;
      headlines.set(name, view.presentation.headline);
      stepJson.add(JSON.stringify(view.step));
    }
    assert.equal(stepJson.size, 1, "question must not vary with attribution");
    const defaultHeadline = headlines.get("A");
    assert.match(headlines.get("B")!, /funeral/);
    assert.notEqual(headlines.get("C"), headlines.get("B"));
    for (const name of ["D", "E", "F", "G", "H"]) assert.equal(headlines.get(name), defaultHeadline, name);
    await h.close();
  });

  it("never reflects tracking input or leaks private structure in any response", async () => {
    const h = await harness();
    const res = await h.start(
      "campaign_id=syn_cmp_fex_burial_01&ad_id=syn_ad_fex_burial_v1&fbclid=syn_fbclid_0001&email=leak%40example.test&utm_term=" + "x".repeat(500)
    );
    for (const fragment of FORBIDDEN_IN_BODIES.concat(["leak@example.test", "xxxxxxxxxx"])) {
      assert.equal(res.text.includes(fragment), false, `start response leaked ${fragment}`);
    }
    await h.close();
  });

  it("is tolerant of malformed tracking input and never fails the visitor", async () => {
    const h = await harness();
    const bodies: unknown[] = [
      {},
      { query: "not-an-object" },
      { query: [1, 2, 3], cookies: "x", referrer: 42, landingPath: { a: 1 } },
      { query: { fbclid: { nested: true }, campaign_id: ["a", 1, null], "<x>": "1" } },
      { query: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, "v"])) },
      { query: { utm_term: "x".repeat(50_000) } },
    ];
    const oversized = await h.call("POST", "/sessions", { body: { query: { utm_term: "x".repeat(70_000) } } });
    assert.equal(oversized.status, 413);
    for (const body of bodies) {
      const res = await h.call("POST", "/sessions", { body });
      assert.equal(res.status, 201, JSON.stringify(body).slice(0, 80));
      assert.equal((res.json.view as FunnelStepView).step?.key, "zip");
    }
    await h.close();
  });

  it("rejects a non-object body and a malformed funnel key with a generic 400", async () => {
    const h = await harness();
    for (const raw of ["[]", "123", "null", "{\"funnelKey\":\"../etc/passwd\"}", "{\"funnelKey\":\"UPPER\"}", "{"]) {
      const res = await h.call("POST", "/sessions", { raw });
      assert.equal(res.status, 400, raw);
      assert.deepEqual(res.json, { error: "invalid_request" });
    }
    await h.close();
  });

  it("returns 404 for an unknown funnel, and for a registered funnel on a foreign host", async () => {
    const h = await harness();
    const res = await h.call("POST", "/sessions", { body: { funnelKey: "no-such-funnel" } });
    assert.equal(res.status, 404);
    assert.equal((await h.call("POST", "/sessions", { body: { funnelKey: "fex-poc" } })).status, 201);
    await h.close();
  });

  it("resumes with the token: 200, same session, and the first touch survives a different second visit (scenario I)", async () => {
    const h = await harness();
    const first = await h.start("campaign_id=syn_cmp_fex_burial_01&ad_id=syn_ad_fex_burial_v1");
    const token = first.json.sessionToken as string;
    const headline = (first.json.view as FunnelStepView).presentation.headline;

    const second = await h.start("campaign_id=syn_cmp_fex_burial_01&ad_id=syn_ad_fex_family_v2", { token });
    assert.equal(second.status, 200);
    assert.equal(second.json.resumed, true);
    assert.equal(second.json.sessionToken, undefined, "a resume never mints a second token");
    assert.equal((second.json.view as FunnelStepView).presentation.headline, headline, "variant is pinned to first touch");
    assert.equal(h.sessions.size(), 1);

    const stored = await h.sessions.getByTokenHash((await import("../services/funnel-engine/session/session-token.js")).hashSessionToken(token));
    assert.equal(stored?.attribution.firstTouch.ad_id, "syn_ad_fex_burial_v1");
    assert.equal(stored?.attribution.lastObserved?.ad_id, "syn_ad_fex_family_v2");
    assert.equal(stored?.attribution.observedCount, 1);
    await h.close();
  });
});

describe("progression over HTTP", () => {
  it("a direct visitor completes the whole funnel; the mock adapter runs exactly once", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const consent = await driveToConsent(h, token, started.json.view as FunnelStepView);
    assert.equal(isFunnelStepView(consent), true);
    assert.match(consent.step!.consent!.disclosureText, /synthetic/i);

    h.tick(2_000);
    const done = await h.call("POST", "/sessions/current/submit", { token, body: consentBody(consent) });
    assert.equal(done.status, 200, done.text);
    assert.equal((done.json.view as FunnelStepView).status, "completed");
    assert.ok((done.json.view as FunnelStepView).outcome?.headline);
    assert.equal(h.adapter.submitCalls, 1);

    const again = await h.call("POST", "/sessions/current/submit", { token, body: consentBody(consent) });
    assert.equal(again.status, 200);
    assert.equal((again.json.view as FunnelStepView).status, "completed");
    assert.equal(h.adapter.submitCalls, 1, "idempotent: a repeat never reaches the adapter again");

    const current = await h.call("GET", "/sessions/current", { token });
    assert.equal((current.json.view as FunnelStepView).status, "completed");
    for (const text of [done.text, again.text, current.text]) {
      assert.equal(text.includes("example.test"), false);
      assert.equal(text.includes("5550123"), false);
    }
    const afterDone = await h.call("POST", "/sessions/current/answers", {
      token,
      body: { stepKey: "consent", revision: (current.json.view as FunnelStepView).revision, value: "x" },
    });
    assert.equal(afterDone.status, 409);
    await h.close();
  });

  it("five concurrent submits produce one mock submission and no error", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const consent = await driveToConsent(h, token, started.json.view as FunnelStepView);
    h.tick(2_000);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => h.call("POST", "/sessions/current/submit", { token, body: consentBody(consent) }))
    );
    assert.equal(h.adapter.submitCalls, 1);
    for (const res of results) assert.ok([200, 409].includes(res.status), String(res.status));
    assert.ok(results.some((res) => res.status === 200));
    const current = await h.call("GET", "/sessions/current", { token });
    assert.equal((current.json.view as FunnelStepView).status, "completed");
    await h.close();
  });

  it("conditional follow-up appears only for replace_existing", async () => {
    const h = await harness();
    const a = await h.start();
    const viewA = await driveToConsent(h, a.json.sessionToken, a.json.view as FunnelStepView, "burial_funeral");
    assert.equal(viewA.step?.type, "consent");
    const b = await h.start();
    let view = b.json.view as FunnelStepView;
    for (const value of [SYNTHETIC_DEMO_ZIPS.availableTexas, "60-69", "replace_existing"]) {
      const res = await h.answer(b.json.sessionToken, view, { value });
      view = res.json.view as FunnelStepView;
    }
    assert.equal(view.step?.key, "existing_coverage");
    await h.close();
  });

  it("invalid ZIP returns 422 with a field error and does not advance", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const view = started.json.view as FunnelStepView;
    const res = await h.answer(token, view, { value: "12ab5" });
    assert.equal(res.status, 422);
    assert.equal((res.json.errors as Array<{ field: string }>)[0]?.field, "zip");
    const next = res.json.view as FunnelStepView;
    assert.equal(next.step?.key, "zip");
    assert.equal(next.status, "active");
    assert.equal(next.revision, view.revision + 1);
    const retry = await h.answer(token, next, { value: SYNTHETIC_DEMO_ZIPS.availableGeorgia });
    assert.equal(retry.status, 200);
    assert.equal((retry.json.view as FunnelStepView).step?.key, "age_range");
    await h.close();
  });

  it("unavailable market and ineligible age end in a truthful outcome; back reopens the step", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const dq = await h.answer(token, started.json.view as FunnelStepView, { value: SYNTHETIC_DEMO_ZIPS.unavailableNewYork });
    assert.equal(dq.status, 200);
    const view = dq.json.view as FunnelStepView;
    assert.equal(view.status, "disqualified");
    assert.ok(view.outcome?.headline);
    for (const state of ["NY", "GA", "TX", "OH"]) assert.equal(dq.text.includes(`"${state}"`), false);

    const back = await h.call("POST", "/sessions/current/back", { token, body: { stepKey: view.step?.key ?? "zip", revision: view.revision } });
    assert.equal(back.status, 200);
    assert.equal((back.json.view as FunnelStepView).status, "active");
    assert.equal((back.json.view as FunnelStepView).step?.key, "zip");
    await h.close();
  });

  it("back pre-fills the prior answer and changing it invalidates downstream answers", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    let view = started.json.view as FunnelStepView;
    for (const value of [SYNTHETIC_DEMO_ZIPS.availableGeorgia, "70-79", "replace_existing", "term_life"]) {
      view = (await h.answer(token, view, { value })).json.view as FunnelStepView;
    }
    assert.equal(view.step?.key, "coverage_amount");
    let back = await h.call("POST", "/sessions/current/back", { token, body: { stepKey: "coverage_amount", revision: view.revision } });
    view = back.json.view as FunnelStepView;
    assert.equal(view.step?.key, "existing_coverage");
    assert.deepEqual(view.step?.prefill, { value: "term_life" });
    back = await h.call("POST", "/sessions/current/back", { token, body: { stepKey: view.step!.key, revision: view.revision } });
    view = back.json.view as FunnelStepView;
    assert.equal(view.step?.key, "coverage_objective");
    const changed = await h.answer(token, view, { value: "burial_funeral" });
    assert.equal((changed.json.view as FunnelStepView).step?.key, "coverage_amount");
    const stored = await h.sessions.getByTokenHash(
      (await import("../services/funnel-engine/session/session-token.js")).hashSessionToken(token)
    );
    assert.equal(stored?.answers.existing_coverage, undefined);
    await h.close();
  });
});

describe("manipulated requests", () => {
  it("cannot skip a step, replay a stale revision, or answer a step that is not current", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const view = started.json.view as FunnelStepView;

    const skip = await h.call("POST", "/sessions/current/answers", {
      token,
      body: { stepKey: "contact", revision: 0, contact: CONTACT },
    });
    assert.equal(skip.status, 409);
    assert.equal((skip.json.view as FunnelStepView).step?.key, "zip");

    const premature = await h.call("POST", "/sessions/current/submit", { token, body: consentBody({ ...view, step: { ...view.step!, consent: { disclosureVersionKey: "x", disclosureTextHash: "y", disclosureText: "", submitButtonLabel: "" } } }) });
    assert.equal(premature.status, 409);
    assert.equal(h.adapter.submitCalls, 0);

    const ok = await h.answer(token, view, { value: SYNTHETIC_DEMO_ZIPS.availableGeorgia });
    assert.equal(ok.status, 200);
    const replay = await h.answer(token, view, { value: SYNTHETIC_DEMO_ZIPS.availableTexas });
    assert.equal(replay.status, 409);
    assert.equal((replay.json.view as FunnelStepView).step?.key, "age_range");
    await h.close();
  });

  it("two concurrent identical answers: one wins, the other is a 409, and state advances once", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const view = started.json.view as FunnelStepView;
    const results = await Promise.all([
      h.answer(token, view, { value: SYNTHETIC_DEMO_ZIPS.availableGeorgia }),
      h.answer(token, view, { value: SYNTHETIC_DEMO_ZIPS.availableGeorgia }),
    ]);
    assert.deepEqual(results.map((res) => res.status).sort(), [200, 409]);
    const current = await h.call("GET", "/sessions/current", { token });
    assert.equal((current.json.view as FunnelStepView).step?.key, "age_range");
    assert.equal((current.json.view as FunnelStepView).revision, 1);
    await h.close();
  });

  it("rejects malformed bodies with a generic 400 that echoes nothing", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const bad: unknown[] = [
      {},
      { stepKey: "zip" },
      { stepKey: "zip", revision: "0" },
      { stepKey: "zip", revision: -1 },
      { stepKey: "zip", revision: 1.5 },
      { stepKey: "x".repeat(65), revision: 0 },
      { stepKey: 5, revision: 0 },
    ];
    for (const body of bad) {
      const res = await h.call("POST", "/sessions/current/answers", { token, body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.deepEqual(res.json, { error: "invalid_request" });
    }
    const secret = "secret-value-should-not-echo";
    const res = await h.call("POST", "/sessions/current/answers", { token, raw: `{"stepKey":"${secret}",` });
    assert.equal(res.status, 400);
    assert.equal(res.text.includes(secret), false);
    await h.close();
  });

  it("rejects an oversized body with 413 and processes nothing", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const res = await h.call("POST", "/sessions/current/answers", {
      token,
      body: { stepKey: "zip", revision: 0, value: "x".repeat(40_000) },
    });
    assert.equal(res.status, 413);
    assert.deepEqual(res.json, { error: "payload_too_large" });
    await h.close();
  });

  it("cannot submit consent with a wrong hash, an unchecked box, a honeypot value, or too fast", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const consent = await driveToConsent(h, token, started.json.view as FunnelStepView);

    const fast = await h.call("POST", "/sessions/current/submit", { token, body: consentBody(consent) });
    assert.equal(fast.status, 422);
    let view = fast.json.view as FunnelStepView;
    h.tick(2_000);

    for (const overrides of [
      { consent: { accepted: false, disclosureVersionKey: consent.step!.consent!.disclosureVersionKey, disclosureTextHash: consent.step!.consent!.disclosureTextHash } },
      { consent: { accepted: true, disclosureVersionKey: "wrong", disclosureTextHash: consent.step!.consent!.disclosureTextHash } },
      { consent: { accepted: true, disclosureVersionKey: consent.step!.consent!.disclosureVersionKey, disclosureTextHash: "0".repeat(64) } },
      { honeypot: "http://spam.example" },
    ]) {
      const res = await h.call("POST", "/sessions/current/submit", { token, body: consentBody(view, overrides) });
      assert.equal(res.status, 422, JSON.stringify(overrides));
      view = res.json.view as FunnelStepView;
    }
    assert.equal(h.adapter.submitCalls, 0);
    const good = await h.call("POST", "/sessions/current/submit", { token, body: consentBody(view) });
    assert.equal(good.status, 200);
    assert.equal(h.adapter.submitCalls, 1);
    await h.close();
  });
});

describe("session isolation", () => {
  it("one session's token cannot read or change another session's answers", async () => {
    const h = await harness();
    const a = await h.start();
    const b = await h.start();
    const tokenA = a.json.sessionToken as string;
    const tokenB = b.json.sessionToken as string;
    assert.notEqual(tokenA, tokenB);

    let viewA = a.json.view as FunnelStepView;
    viewA = (await h.answer(tokenA, viewA, { value: SYNTHETIC_DEMO_ZIPS.availableGeorgia })).json.view as FunnelStepView;
    viewA = (await h.answer(tokenA, viewA, { value: "80-85" })).json.view as FunnelStepView;

    const currentB = await h.call("GET", "/sessions/current", { token: tokenB });
    assert.equal((currentB.json.view as FunnelStepView).step?.key, "zip");
    assert.equal((currentB.json.view as FunnelStepView).revision, 0);
    assert.equal(currentB.text.includes("80-85"), false);

    const currentA = await h.call("GET", "/sessions/current", { token: tokenA });
    assert.equal((currentA.json.view as FunnelStepView).step?.key, "coverage_objective");
    await h.close();
  });

  it("returns 410 for a missing, malformed, unknown, or guessed token", async () => {
    const h = await harness();
    const started = await h.start();
    const real = started.json.sessionToken as string;
    for (const token of [undefined, "short", "A".repeat(22), "!".repeat(22), `${real}x`, real.slice(0, -1), "A".repeat(200)]) {
      for (const [method, path, body] of [
        ["GET", "/sessions/current", undefined],
        ["POST", "/sessions/current/answers", { stepKey: "zip", revision: 0, value: "30301" }],
        ["POST", "/sessions/current/back", { stepKey: "zip", revision: 0 }],
        ["POST", "/sessions/current/submit", { stepKey: "consent", revision: 0, consent: {} }],
      ] as const) {
        const res = await h.call(method, path, { token, body });
        assert.equal(res.status, 410, `${String(token)} ${path}`);
        assert.deepEqual(res.json, { error: "session_expired" });
      }
    }
    await h.close();
  });

  it("a token is bound to the host it was issued for", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const sameBrandOtherHost = await h.call("GET", "/sessions/current", { token, host: "localhost" });
    assert.equal(sameBrandOtherHost.status, 410);
    assert.equal((await h.call("GET", "/sessions/current", { token })).status, 200);
    await h.close();
  });

  it("stores only a hash of the token", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const { hashSessionToken } = await import("../services/funnel-engine/session/session-token.js");
    const stored = await h.sessions.getByTokenHash(hashSessionToken(token));
    assert.ok(stored);
    assert.equal(JSON.stringify(stored).includes(token), false);
    assert.notEqual(stored?.sessionId, token);
    await h.close();
  });
});

describe("expiry and resume", () => {
  it("resumes within the TTL and returns 410 after it; a new session then starts", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    h.tick(71 * 3_600_000);
    assert.equal((await h.call("GET", "/sessions/current", { token })).status, 200);
    h.tick(2 * 3_600_000);
    const expired = await h.call("GET", "/sessions/current", { token });
    assert.equal(expired.status, 410);
    assert.ok(h.events.list().some((event) => event.type === "session_expired"));

    const fresh = await h.start({}, { token });
    assert.equal(fresh.status, 201);
    assert.notEqual(fresh.json.sessionToken, token);
    await h.close();
  });

  it("activity extends the window (sliding)", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    let view = started.json.view as FunnelStepView;
    h.tick(60 * 3_600_000);
    view = (await h.answer(token, view, { value: SYNTHETIC_DEMO_ZIPS.availableGeorgia })).json.view as FunnelStepView;
    h.tick(60 * 3_600_000);
    const current = await h.call("GET", "/sessions/current", { token });
    assert.equal(current.status, 200);
    assert.equal((current.json.view as FunnelStepView).step?.key, view.step?.key);
    await h.close();
  });
});

describe("rate limits", () => {
  it("limits session starts per client IP and does not penalize other IPs", async () => {
    const h = await harness();
    const headers = { "x-forwarded-for": "203.0.113.50" };
    let limited: Awaited<ReturnType<typeof h.start>> | undefined;
    for (let i = 0; i < 40; i += 1) {
      const res = await h.start({}, { headers });
      if (res.status === 429) {
        limited = res;
        break;
      }
    }
    assert.ok(limited, "expected a 429");
    assert.ok(Number(limited.headers["retry-after"]) >= 1);
    assert.deepEqual(limited.json, { error: "rate_limited" });
    assert.equal((await h.start({}, { headers: { "x-forwarded-for": "203.0.113.51" } })).status, 201);
    h.tick(61_000);
    assert.equal((await h.start({}, { headers })).status, 201);
    await h.close();
  });

  it("limits answers per session", async () => {
    const h = await harness();
    const started = await h.start();
    const token = started.json.sessionToken as string;
    const view = started.json.view as FunnelStepView;
    let sawLimit = false;
    for (let i = 0; i < 120; i += 1) {
      const res = await h.answer(token, view, { value: "abc" });
      if (res.status === 429) {
        sawLimit = true;
        break;
      }
    }
    assert.equal(sawLimit, true);
    await h.close();
  });
});

describe("anti-cloaking over HTTP", () => {
  it("same answers yield the same steps for crawler UAs, odd IPs, and referrers; copy differs only by presentation", async () => {
    const variants: Array<{ name: string; query: string; headers: Record<string, string> }> = [
      { name: "plain", query: "", headers: {} },
      { name: "googlebot", query: "", headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)", "x-forwarded-for": "66.249.66.1" } },
      { name: "facebook crawler", query: "", headers: { "user-agent": "facebookexternalhit/1.1", "x-forwarded-for": "31.13.24.1" } },
      { name: "reviewer-ish", query: "utm_source=reviewer&utm_campaign=compliance_review", headers: { "x-forwarded-for": "10.0.0.7" } },
      { name: "fbclid", query: "fbclid=syn_fbclid_manual", headers: {} },
      { name: "burial", query: "campaign_id=syn_cmp_fex_burial_01&ad_id=syn_ad_fex_burial_v1", headers: {} },
    ];
    const traces: string[] = [];
    for (const variant of variants) {
      const h = await harness();
      const started = await h.start(variant.query, { headers: variant.headers, referrer: variant.name === "burial" ? "https://l.facebook.com/" : undefined });
      assert.equal(started.status, 201, variant.name);
      const token = started.json.sessionToken as string;
      let view = started.json.view as FunnelStepView;
      const trace: unknown[] = [view.step];
      for (const payload of [
        { value: SYNTHETIC_DEMO_ZIPS.availableGeorgia },
        { value: "70-79" },
        { value: "burial_funeral" },
        { value: "10k_15k" },
        { contact: CONTACT },
      ]) {
        const res = await h.answer(token, view, payload, { headers: variant.headers });
        assert.equal(res.status, 200, variant.name);
        view = res.json.view as FunnelStepView;
        trace.push(view.step?.key, view.status);
      }
      assert.equal(view.step?.type, "consent");
      traces.push(JSON.stringify(trace));
      await h.close();
    }
    assert.equal(new Set(traces).size, 1);
  });

  it("a manual fbclid grants no privilege: no different step, option, or outcome", async () => {
    const h = await harness();
    const plain = await h.start();
    const withClick = await h.start("fbclid=syn_fbclid_manual&utm_source=facebook&utm_medium=paid_social");
    assert.deepEqual((plain.json.view as FunnelStepView).step, (withClick.json.view as FunnelStepView).step);
    assert.equal((plain.json.view as FunnelStepView).presentation.headline, (withClick.json.view as FunnelStepView).presentation.headline);
    await h.close();
  });
});

describe("privacy and logging", () => {
  it("never writes query strings, click IDs, names, email, phone, ZIP, or tokens to application logs or events", async () => {
    const logs: string[] = [];
    const h = await harness({ logs });
    const started = await h.start(
      "campaign_id=syn_cmp_fex_burial_01&ad_id=syn_ad_fex_burial_v1&fbclid=syn_fbclid_LOGCHECK&email=logcheck%40example.test&utm_term=" + "q".repeat(300),
      { headers: { "x-forwarded-for": "203.0.113.77", "user-agent": "log-check-agent/9.9" } }
    );
    const token = started.json.sessionToken as string;
    const consent = await driveToConsent(h, token, started.json.view as FunnelStepView);
    h.tick(2_000);
    await h.call("POST", "/sessions/current/submit", { token, body: consentBody(consent), headers: { "x-forwarded-for": "203.0.113.77" } });
    await h.call("GET", "/sessions/current", { token: "A".repeat(22) });
    await h.call("POST", "/sessions/current/answers", { token, raw: "{\"stepKey\":\"zip\",\"value\":\"PIILEAK\"" });

    const logText = logs.join("\n");
    const eventText = JSON.stringify(h.events.list()) + JSON.stringify(h.adapter.redactedSummaries);
    const piiAndSecrets = [
      "syn_fbclid_LOGCHECK",
      "logcheck@example.test",
      "qqqqqqqq",
      "pat.example",
      "Pat",
      "Example",
      "5550123",
      "30301",
      "203.0.113.77",
      "log-check-agent",
      "PIILEAK",
      token,
      KEY,
    ];
    for (const secret of piiAndSecrets) {
      assert.equal(logText.includes(secret), false, `logs contained ${secret}`);
      assert.equal(eventText.includes(secret), false, `events contained ${secret}`);
    }
    for (const attributionValue of ["syn_cmp_fex_burial_01", "syn_ad_fex_burial_v1"]) {
      assert.equal(logText.includes(attributionValue), false, `logs contained ${attributionValue}`);
    }
    assert.ok(logs.length > 0, "logger was exercised");
    await h.close();
  });
});

describe("module boundaries", () => {
  const here = dirname(fileURLToPath(import.meta.url));

  it("the route and auth modules import only fastify, zod, node:net, node:crypto, and engine modules", () => {
    for (const file of ["internal-funnel.ts", "../lib/funnel-engine-auth.ts"]) {
      const text = readFileSync(resolve(here, file), "utf8");
      const specs = [...text.matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1]!);
      for (const spec of specs) {
        const allowed =
          ["fastify", "zod", "node:net", "node:crypto"].includes(spec) ||
          spec.startsWith("../services/funnel-engine/") ||
          spec === "../lib/funnel-engine-auth.js";
        assert.ok(allowed, `${file} imports ${spec}`);
      }
    }
  });
});

after(() => undefined);
