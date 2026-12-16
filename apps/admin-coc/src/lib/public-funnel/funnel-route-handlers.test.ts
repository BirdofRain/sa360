import assert from "node:assert/strict";
import test from "node:test";

import { handleFunnelMutation, handleFunnelStart, type FunnelHandlerDeps } from "./funnel-route-handlers.ts";
import { fakeEngine, TEST_KEY, TEST_TOKEN, viewFixture, type FakeCall } from "./funnel-test-fixtures.ts";

const ORIGIN = "http://fex-demo.localhost:3100";

function deps(
  responder: Parameters<typeof fakeEngine>[0],
  overrides: Partial<FunnelHandlerDeps> = {}
): { deps: FunnelHandlerDeps; calls: FakeCall[] } {
  const { calls, fetchImpl } = fakeEngine(responder);
  return {
    calls,
    deps: {
      engineEnabled: true,
      config: { baseUrl: "http://engine.test", key: TEST_KEY, fetchImpl },
      now: () => new Date("2026-01-01T00:00:00Z"),
      ...overrides,
    },
  };
}

const created = () => ({
  status: 201,
  body: { sessionToken: TEST_TOKEN, expiresAt: "2026-01-01T02:00:00.000Z", view: viewFixture() },
});

function withHeaders(request: Request, headers: Record<string, string>): Request {
  for (const [name, value] of Object.entries(headers)) if (value !== "") request.headers.set(name, value);
  return request;
}

function startRequest(search = "", headers: Record<string, string> = {}): Request {
  return withHeaders(new Request(`${ORIGIN}/funnel/default/start${search}`), {
    "x-forwarded-host": "fex-demo.localhost:3100",
    ...headers,
  });
}

function post(path: string, form: Record<string, string>, headers: Record<string, string> = {}): Request {
  return withHeaders(
    new Request(`${ORIGIN}/funnel/default/${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    }),
    {
      "x-forwarded-host": "fex-demo.localhost:3100",
      origin: ORIGIN,
      cookie: `sa360_funnel_sid=${TEST_TOKEN}`,
      ...headers,
    }
  );
}

test("start: sets an HttpOnly Lax cookie and 303s to a relative clean URL with only the marker", async () => {
  const ctx = deps(created);
  const response = await handleFunnelStart(
    startRequest("?fbclid=IwAR_x&utm_source=facebook&campaign_id=c1&junk=1"),
    "default",
    ctx.deps
  );
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/funnel/default?fs=1");
  assert.equal(response.headers.get("cache-control"), "no-store, private, max-age=0");
  const cookie = response.headers.get("set-cookie")!;
  assert.match(cookie, new RegExp(`^sa360_funnel_sid=${TEST_TOKEN};`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/i);
  assert.match(cookie, /Path=\/funnel/);
  assert.equal(/Secure/.test(cookie), false, "plain http locally");
  assert.match(cookie, /Max-Age=7200/);

  const body = ctx.calls[0]!.body as { query: Record<string, unknown>; funnelKey?: string; landingPath: string };
  assert.deepEqual(body.query, { fbclid: "IwAR_x", utm_source: "facebook", campaign_id: "c1", junk: "1" });
  assert.equal(body.funnelKey, undefined, "default segment is not sent");
  assert.equal(body.landingPath, "/funnel/default");
});

test("start: Secure is added over https, and a redirect never echoes the tracking query", async () => {
  const ctx = deps(created);
  const response = await handleFunnelStart(
    startRequest("?fbclid=secret-click-id", { "x-forwarded-proto": "https" }),
    "fex-poc",
    ctx.deps
  );
  assert.match(response.headers.get("set-cookie")!, /Secure/);
  const location = response.headers.get("location")!;
  assert.equal(location, "/funnel/fex-poc?fs=1");
  assert.equal(location.includes("secret"), false);
  assert.equal((ctx.calls[0]!.body as { funnelKey?: string }).funnelKey, "fex-poc");
});

test("start: the redirect cannot be steered by the host header or query", async () => {
  const ctx = deps(created);
  const response = await handleFunnelStart(
    startRequest("?next=https://evil.example&redirect=//evil.example", { "x-forwarded-host": "evil.example" }),
    "default",
    ctx.deps
  );
  assert.equal(response.headers.get("location"), "/funnel/default?fs=1");
});

test("start: no tracking at all still creates a session (direct visit)", async () => {
  const ctx = deps(created);
  const response = await handleFunnelStart(startRequest(), "default", ctx.deps);
  assert.equal(response.status, 303);
  assert.deepEqual((ctx.calls[0]!.body as { query: unknown }).query, {});
});

test("start: forwards only fbc and fbp cookies and the existing session token for resume", async () => {
  const ctx = deps(() => ({ status: 200, body: { view: viewFixture() } }));
  const response = await handleFunnelStart(
    startRequest("", { cookie: `sa360_funnel_sid=${TEST_TOKEN}; _fbc=fb.1.1.abc; _fbp=fb.1.1.def; other=secret` }),
    "default",
    ctx.deps
  );
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("set-cookie"), null, "resume does not mint a new cookie");
  const call = ctx.calls[0]!;
  assert.equal(call.headers["x-sa360-funnel-session"], TEST_TOKEN);
  assert.deepEqual((call.body as { cookies: unknown }).cookies, { fbc: "fb.1.1.abc", fbp: "fb.1.1.def" });
  assert.equal(JSON.stringify(call.body).includes("secret"), false);
});

test("start: flag off or unknown segment is a 404 and never calls the engine", async () => {
  const off = deps(created, { engineEnabled: false });
  assert.equal((await handleFunnelStart(startRequest(), "default", off.deps)).status, 404);
  assert.equal(off.calls.length, 0);
  const ctx = deps(created);
  for (const segment of ["../x", "UPPER", "a/b", ""]) {
    assert.equal((await handleFunnelStart(startRequest(), segment, ctx.deps)).status, 404, segment);
  }
  assert.equal(ctx.calls.length, 0);
});

test("start: missing config is 503, engine outage is 503, unknown host is 404, rate limit is 429", async () => {
  assert.equal((await handleFunnelStart(startRequest(), "default", deps(created, { config: null }).deps)).status, 503);
  assert.equal((await handleFunnelStart(startRequest(), "default", deps(() => new Error("down")).deps)).status, 503);
  assert.equal((await handleFunnelStart(startRequest(), "default", deps(() => ({ status: 404, body: {} })).deps)).status, 404);
  const limited = await handleFunnelStart(startRequest(), "default", deps(() => ({ status: 429, headers: { "retry-after": "20" } })).deps);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "20");
});

test("answer: posts the value, 303s back to the clean URL, and keeps answers out of the URL", async () => {
  const ctx = deps(() => ({ status: 200, body: { view: viewFixture({ revision: 1 }) } }));
  const response = await handleFunnelMutation(post("answer", { stepKey: "zip", revision: "0", value: "75001" }), "default", "answer", ctx.deps);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/funnel/default");
  assert.deepEqual(ctx.calls[0]!.body, { stepKey: "zip", revision: 0, value: "75001" });
  assert.equal(ctx.calls[0]!.url.endsWith("/sessions/current/answers"), true);
});

test("answer: validation rejections and stale revisions redirect to the page, which renders the stored message", async () => {
  for (const status of [409, 422]) {
    const ctx = deps(() => ({ status, body: { view: viewFixture({ errors: [{ field: "value", message: "Enter a 5-digit ZIP." }] }) } }));
    const response = await handleFunnelMutation(post("answer", { stepKey: "zip", revision: "0", value: "abc" }), "default", "answer", ctx.deps);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/funnel/default");
  }
});

test("answer: contact kind sends the four allowlisted fields and nothing else", async () => {
  const ctx = deps(() => ({ status: 200, body: { view: viewFixture() } }));
  await handleFunnelMutation(
    post("answer", {
      stepKey: "contact",
      revision: "4",
      kind: "contact",
      firstName: "Pat",
      lastName: "Example",
      email: "pat@example.invalid",
      phone: "5555550100",
      isAdmin: "true",
      client_account_id: "x",
    }),
    "default",
    "answer",
    ctx.deps
  );
  assert.deepEqual(ctx.calls[0]!.body, {
    stepKey: "contact",
    revision: 4,
    contact: { firstName: "Pat", lastName: "Example", email: "pat@example.invalid", phone: "5555550100" },
  });
});

test("back and submit hit their endpoints; submit sends consent fields and honeypot", async () => {
  const ctx = deps(() => ({ status: 200, body: { view: viewFixture() } }));
  await handleFunnelMutation(post("back", { stepKey: "age_range", revision: "2" }), "default", "back", ctx.deps);
  await handleFunnelMutation(
    post("submit", { stepKey: "consent", revision: "5", accepted: "on", disclosureVersionKey: "v1", disclosureTextHash: "h", website: "" }),
    "default",
    "submit",
    ctx.deps
  );
  assert.equal(ctx.calls[0]!.url.endsWith("/sessions/current/back"), true);
  assert.deepEqual(ctx.calls[0]!.body, { stepKey: "age_range", revision: 2 });
  assert.equal(ctx.calls[1]!.url.endsWith("/sessions/current/submit"), true);
  assert.deepEqual(ctx.calls[1]!.body, {
    stepKey: "consent",
    revision: 5,
    consent: { accepted: true, disclosureVersionKey: "v1", disclosureTextHash: "h" },
    honeypot: "",
  });
});

test("submit: an unchecked box sends accepted false; consent is never inferred", async () => {
  const ctx = deps(() => ({ status: 422, body: { view: viewFixture() } }));
  await handleFunnelMutation(post("submit", { stepKey: "consent", revision: "5", disclosureVersionKey: "v1", disclosureTextHash: "h" }), "default", "submit", ctx.deps);
  assert.equal((ctx.calls[0]!.body as { consent: { accepted: boolean } }).consent.accepted, false);
});

test("mutations: cross-origin and non-form posts are refused before reaching the engine", async () => {
  const ctx = deps(() => ({ status: 200, body: { view: viewFixture() } }));
  const crossOrigin = await handleFunnelMutation(
    post("answer", { stepKey: "zip", revision: "0", value: "75001" }, { origin: "https://evil.example" }),
    "default",
    "answer",
    ctx.deps
  );
  assert.equal(crossOrigin.status, 403);
  const json = await handleFunnelMutation(
    post("answer", {}, { "content-type": "application/json" }),
    "default",
    "answer",
    ctx.deps
  );
  assert.equal(json.status, 415);
  assert.equal(ctx.calls.length, 0);
});

test("mutations: no cookie goes to start; gone goes to start; bad fields go back to the page", async () => {
  const ctx = deps(() => ({ status: 410 }));
  const noCookie = await handleFunnelMutation(
    post("answer", { stepKey: "zip", revision: "0", value: "1" }, { cookie: "" }),
    "default",
    "answer",
    ctx.deps
  );
  assert.equal(noCookie.headers.get("location"), "/funnel/default/start");
  assert.equal(ctx.calls.length, 0);

  const gone = await handleFunnelMutation(post("answer", { stepKey: "zip", revision: "0", value: "1" }), "default", "answer", ctx.deps);
  assert.equal(gone.headers.get("location"), "/funnel/default/start");

  const bad = await handleFunnelMutation(post("answer", { stepKey: "zip", revision: "-1", value: "1" }), "default", "answer", ctx.deps);
  assert.equal(bad.headers.get("location"), "/funnel/default");
  assert.equal(ctx.calls.length, 1, "bad revision never reached the engine");
});

test("mutations: engine outage and rate limit redirect to the page with a fixed notice key", async () => {
  const down = await handleFunnelMutation(
    post("answer", { stepKey: "zip", revision: "0", value: "1" }),
    "default",
    "answer",
    deps(() => new Error("down")).deps
  );
  assert.equal(down.headers.get("location"), "/funnel/default?notice=unavailable");
  const limited = await handleFunnelMutation(
    post("answer", { stepKey: "zip", revision: "0", value: "1" }),
    "default",
    "answer",
    deps(() => ({ status: 429 })).deps
  );
  assert.equal(limited.headers.get("location"), "/funnel/default?notice=rate_limited");
});

test("mutations: flag off is a 404", async () => {
  const ctx = deps(() => ({ status: 200, body: { view: viewFixture() } }), { engineEnabled: false });
  assert.equal((await handleFunnelMutation(post("answer", { stepKey: "zip", revision: "0" }), "default", "answer", ctx.deps)).status, 404);
  assert.equal(ctx.calls.length, 0);
});
