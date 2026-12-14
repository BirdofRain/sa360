import assert from "node:assert/strict";
import test from "node:test";

import {
  collectQuery,
  forwardedIp,
  hasTrackingQuery,
  isHttpsRequest,
  isSameOriginPost,
  isValidFunnelSegment,
  parseNotice,
  readCookieValue,
  requestHost,
} from "./funnel-request.ts";

const headers = (record: Record<string, string>) => new Headers(record);

test("requestHost prefers the forwarded host and strips ports", () => {
  assert.equal(requestHost(headers({ host: "a.localhost:3100" })), "a.localhost");
  assert.equal(requestHost(headers({ host: "internal", "x-forwarded-host": "FEX-DEMO.localhost" })), "fex-demo.localhost");
  assert.equal(requestHost(headers({})), null);
});

test("forwardedIp accepts only address-looking first values", () => {
  assert.equal(forwardedIp(headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" })), "203.0.113.9");
  assert.equal(forwardedIp(headers({ "x-forwarded-for": "2001:db8::1" })), "2001:db8::1");
  assert.equal(forwardedIp(headers({ "x-forwarded-for": "<script>" })), undefined);
  assert.equal(forwardedIp(headers({ "x-forwarded-for": "9".repeat(60) })), undefined);
  assert.equal(forwardedIp(headers({})), undefined);
});

test("same-origin check: absent is allowed, matching is allowed, anything else is not", () => {
  assert.equal(isSameOriginPost(headers({ host: "fex-demo.localhost:3100" })), true);
  assert.equal(isSameOriginPost(headers({ host: "fex-demo.localhost:3100", origin: "http://fex-demo.localhost:3100" })), true);
  assert.equal(isSameOriginPost(headers({ host: "fex-demo.localhost", origin: "https://evil.example" })), false);
  assert.equal(isSameOriginPost(headers({ host: "fex-demo.localhost", origin: "null" })), false);
  assert.equal(isSameOriginPost(headers({ host: "fex-demo.localhost", origin: "not a url" })), false);
});

test("collectQuery is bounded and keeps repeated keys as arrays", () => {
  const query = collectQuery([
    ["campaign_id", "a"],
    ["campaign_id", "b"],
    ["utm_term", "x".repeat(5000)],
  ]);
  assert.deepEqual(query.campaign_id, ["a", "b"]);
  assert.equal((query.utm_term as string).length, 1024);

  const many = collectQuery(Array.from({ length: 500 }, (_, i) => [`k${i}`, "v"] as [string, string]));
  assert.equal(Object.keys(many).length, 64);
  const repeated = collectQuery(Array.from({ length: 30 }, () => ["k", "v"] as [string, string]));
  assert.equal((repeated.k as string[]).length, 8);
});

test("only keys other than the start marker and notice count as tracking", () => {
  assert.equal(hasTrackingQuery([]), false);
  assert.equal(hasTrackingQuery(["fs"]), false);
  assert.equal(hasTrackingQuery(["fs", "notice"]), false);
  assert.equal(hasTrackingQuery(["fs", "fbclid"]), true);
  assert.equal(hasTrackingQuery(["utm_source"]), true);
});

test("cookie helpers", () => {
  assert.equal(readCookieValue("a=1; sa360_funnel_sid=abc; b=2", "sa360_funnel_sid"), "abc");
  assert.equal(readCookieValue("a=1", "sa360_funnel_sid"), undefined);
  assert.equal(readCookieValue(null, "x"), undefined);
});

test("https detection prefers the proxy header", () => {
  assert.equal(isHttpsRequest(headers({ "x-forwarded-proto": "https" }), "http:"), true);
  assert.equal(isHttpsRequest(headers({ "x-forwarded-proto": "http" }), "https:"), false);
  assert.equal(isHttpsRequest(headers({}), "https:"), true);
  assert.equal(isHttpsRequest(headers({}), "http:"), false);
});

test("segments and notices are allowlisted", () => {
  for (const ok of ["fex-poc", "default", "a1"]) assert.equal(isValidFunnelSegment(ok), true);
  for (const bad of ["", "UPPER", "-x", "a/b", "..", "a".repeat(65), "a b"]) assert.equal(isValidFunnelSegment(bad), false, bad);
  assert.equal(parseNotice("rate_limited"), "rate_limited");
  assert.equal(parseNotice("<script>"), undefined);
  assert.equal(parseNotice(undefined), undefined);
});
