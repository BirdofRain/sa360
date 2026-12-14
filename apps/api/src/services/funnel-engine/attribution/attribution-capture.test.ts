import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  attributionFingerprint,
  captureFunnelAttribution,
  deriveSourcePlatform,
  hasRetainedAttribution,
  hasUnresolvedMacro,
  referrerHostOf,
  sanitizeLandingPath,
  type RawQuery,
} from "./attribution-capture.js";

const NOW = new Date("2026-12-14T15:00:00.000Z");

function capture(query: RawQuery, extra: Partial<Parameters<typeof captureFunnelAttribution>[0]> = {}) {
  return captureFunnelAttribution({ query, landingPath: "/funnel/fex-poc", now: NOW, ...extra });
}

function parse(search: string): RawQuery {
  const out: RawQuery = {};
  for (const [key, value] of new URLSearchParams(search)) {
    const existing = out[key];
    out[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return out;
}

describe("captureFunnelAttribution: allowlist and formats", () => {
  it("retains every allowlisted value when well formed", () => {
    const result = capture(
      parse(
        "fbclid=syn_fbclid_0001&utm_source=facebook&utm_medium=paid_social&utm_campaign=syn_fex_burial&utm_content=ad%20a&utm_term=final%20expense" +
          "&campaign_id=syn_cmp_fex_burial_01&adset_id=syn_ads_fex_6079_01&ad_id=syn_ad_fex_burial_v1&placement=fb_feed&site_source_name=fb"
      ),
      { cookies: { fbc: "fb.1.1700000000000.syn_abc", fbp: "fb.1.1700000000000.1234567890" } }
    );
    assert.equal(result.fbclid, "syn_fbclid_0001");
    assert.equal(result.utm_content, "ad a");
    assert.equal(result.utm_term, "final expense");
    assert.equal(result.campaign_id, "syn_cmp_fex_burial_01");
    assert.equal(result.placement, "fb_feed");
    assert.equal(result.site_source_name, "fb");
    assert.equal(result.fbc, "fb.1.1700000000000.syn_abc");
    assert.equal(result.fbp, "fb.1.1700000000000.1234567890");
    assert.deepEqual(result.idFormat, { campaign_id: "other", adset_id: "other", ad_id: "other" });
    assert.deepEqual(result.droppedKeys, []);
    assert.deepEqual(result.unrecognizedKeys, []);
    assert.equal(result.capturedAt, NOW.toISOString());
  });

  it("records numeric versus other id formats", () => {
    const result = capture({ campaign_id: "120200000000001", adset_id: "syn_ads_1", ad_id: "42" });
    assert.deepEqual(result.idFormat, { campaign_id: "numeric", adset_id: "other", ad_id: "numeric" });
  });

  it("returns only capturedAt and landingPath for scenario A (no parameters)", () => {
    const result = capture({});
    assert.deepEqual(result, {
      capturedAt: NOW.toISOString(),
      landingPath: "/funnel/fex-poc",
      droppedKeys: [],
      unrecognizedKeys: [],
    });
    assert.equal(hasRetainedAttribution(result), false);
  });

  it("is case sensitive: FBCLID is unrecognized, not retained", () => {
    const result = capture({ FBCLID: "syn_x" });
    assert.equal(result.fbclid, undefined);
    assert.deepEqual(result.unrecognizedKeys, ["FBCLID"]);
  });
});

describe("captureFunnelAttribution: unresolved macros (scenario E)", () => {
  it("drops unresolved Meta macros and names the keys", () => {
    const result = capture(parse("campaign_id={{campaign.id}}&ad_id={{ad.id}}&adset_id={{adset.id}}&placement={{placement}}"));
    assert.equal(result.campaign_id, undefined);
    assert.equal(result.ad_id, undefined);
    assert.deepEqual(
      result.droppedKeys.map((entry) => [entry.key, entry.reason]),
      [
        ["campaign_id", "unresolved_macro"],
        ["ad_id", "unresolved_macro"],
        ["adset_id", "unresolved_macro"],
        ["placement", "unresolved_macro"],
      ]
    );
  });

  it("treats a macro in a UTM value as a macro, not as invalid text", () => {
    const result = capture({ utm_campaign: "{{campaign.name}}" });
    assert.equal(result.utm_campaign, undefined);
    assert.deepEqual(result.droppedKeys, [{ key: "utm_campaign", reason: "unresolved_macro" }]);
  });

  it("detects both brace halves", () => {
    assert.equal(hasUnresolvedMacro("{{x}}"), true);
    assert.equal(hasUnresolvedMacro("x}}"), true);
    assert.equal(hasUnresolvedMacro("{x}"), false);
  });

  it("does not let a partially resolved set poison valid keys", () => {
    const result = capture({ campaign_id: "{{campaign.id}}", fbclid: "syn_fbclid_0002" });
    assert.equal(result.fbclid, "syn_fbclid_0002");
    assert.equal(result.campaign_id, undefined);
  });
});

describe("captureFunnelAttribution: hostile input (scenario G)", () => {
  const hostile = parse(
    `ad_id=${encodeURIComponent("<script>alert(1)</script>")}&utm_term=${"x".repeat(2000)}&email=a%40b.test&phone=5550100&utm_source=${encodeURIComponent("<img src=x onerror=1>")}`
  );

  it("drops invalid values and records unrecognized names only", () => {
    const result = capture(hostile);
    assert.equal(result.ad_id, undefined);
    assert.equal(result.utm_term, undefined);
    assert.equal(result.utm_source, undefined);
    assert.deepEqual(
      result.droppedKeys.map((entry) => [entry.key, entry.reason]),
      [
        ["ad_id", "invalid_format"],
        ["utm_term", "invalid_format"],
        ["utm_source", "invalid_format"],
      ]
    );
    assert.deepEqual(result.unrecognizedKeys, ["email", "phone"]);
  });

  it("never stores a hostile or PII value anywhere in the result", () => {
    const serialized = JSON.stringify(capture(hostile));
    for (const secret of ["<script>", "alert(1)", "a@b.test", "5550100", "onerror", "xxxxxxxx"]) {
      assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
    }
  });

  it("sanitizes attacker-controlled key names and caps how many are recorded", () => {
    const query: RawQuery = { "<b>x</b>": "1" };
    for (let i = 0; i < 40; i += 1) query[`junk${i}`] = "v";
    const result = capture(query);
    assert.ok(result.unrecognizedKeys.includes("[invalid_name]"));
    assert.ok(result.unrecognizedKeys.length <= 20);
    assert.equal(JSON.stringify(result).includes("<b>"), false);
  });

  it("rejects bad id charsets, oversized ids, and oversized click ids", () => {
    const result = capture({
      campaign_id: "a b",
      adset_id: "x".repeat(129),
      ad_id: "ok_id-1",
      fbclid: "f".repeat(513),
      placement: "p".repeat(65),
    });
    assert.equal(result.campaign_id, undefined);
    assert.equal(result.adset_id, undefined);
    assert.equal(result.ad_id, "ok_id-1");
    assert.equal(result.fbclid, undefined);
    assert.equal(result.placement, undefined);
    assert.equal(result.droppedKeys.length, 4);
  });

  it("accepts a 512-character click id and a 256-character UTM value, rejects one more", () => {
    assert.equal(capture({ fbclid: "f".repeat(512) }).fbclid?.length, 512);
    assert.equal(capture({ utm_term: "t".repeat(256) }).utm_term?.length, 256);
    assert.equal(capture({ utm_term: "t".repeat(257) }).utm_term, undefined);
  });

  it("strips control and invisible characters from UTM text", () => {
    const result = capture({ utm_campaign: " spring\u0000\u200b sale\u0007 " });
    assert.equal(result.utm_campaign, "spring sale");
    assert.equal(capture({ utm_campaign: "\u0000\u0001" }).utm_campaign, undefined);
  });

  it("ignores prototype-pollution style keys without throwing", () => {
    const query = JSON.parse('{"__proto__":"x","constructor":"y","prototype":"z","fbclid":"syn_ok"}') as RawQuery;
    const result = capture(query);
    assert.equal(result.fbclid, "syn_ok");
    assert.deepEqual(result.unrecognizedKeys.sort(), ["__proto__", "constructor", "prototype"].sort());
    assert.equal(({} as Record<string, unknown>).fbclid, undefined);
  });

  it("only considers the first 64 keys", () => {
    const query: RawQuery = {};
    for (let i = 0; i < 80; i += 1) query[`k${i}`] = "v";
    query.fbclid = "syn_late";
    assert.equal(capture(query).fbclid, undefined);
  });

  it("never throws on non-string values", () => {
    const query = { fbclid: 12, campaign_id: null, ad_id: { a: 1 }, utm_source: [] } as unknown as RawQuery;
    assert.doesNotThrow(() => capture(query));
  });
});

describe("captureFunnelAttribution: duplicates and cookies", () => {
  it("keeps the first value of a repeated key and records duplicate_key", () => {
    const result = capture(parse("campaign_id=syn_first&campaign_id=syn_second"));
    assert.equal(result.campaign_id, "syn_first");
    assert.deepEqual(result.droppedKeys, [{ key: "campaign_id", reason: "duplicate_key" }]);
  });

  it("validates fbc and fbp only when already present", () => {
    assert.equal(capture({}).fbc, undefined);
    const bad = capture({}, { cookies: { fbc: "not-a-cookie", fbp: "fb.1.short.x" } });
    assert.equal(bad.fbc, undefined);
    assert.equal(bad.fbp, undefined);
    assert.deepEqual(
      bad.droppedKeys.map((entry) => entry.key),
      ["_fbc", "_fbp"]
    );
  });

  it("stores the landing path and referrer host, never the query", () => {
    const result = capture(
      { fbclid: "syn_a" },
      { landingPath: "/funnel/fex-poc?fbclid=syn_a#frag", referrer: "https://l.facebook.com/l.php?u=secret&e=1" }
    );
    assert.equal(result.landingPath, "/funnel/fex-poc");
    assert.equal(result.referrerHost, "l.facebook.com");
    assert.equal(JSON.stringify(result).includes("secret"), false);
    assert.equal(sanitizeLandingPath("javascript:alert(1)"), "/");
    assert.equal(sanitizeLandingPath("/ok/../x\u0000"), "/");
    assert.equal(referrerHostOf("not a url"), undefined);
  });
});

describe("source platform and fingerprints", () => {
  it("labels facebook only when fbclid or a facebook-like utm_source is present", () => {
    assert.equal(deriveSourcePlatform(capture({ fbclid: "syn_a" })), "facebook");
    assert.equal(deriveSourcePlatform(capture({ utm_source: "Facebook" })), "facebook");
    assert.equal(deriveSourcePlatform(capture({ utm_source: "newsletter" })), undefined);
    assert.equal(deriveSourcePlatform(capture({})), undefined);
  });

  it("fingerprints retained values only, ignoring timestamps, path, referrer, and drops", () => {
    const a = capture({ campaign_id: "syn_c" }, { now: new Date("2026-01-01T00:00:00Z"), landingPath: "/a" });
    const b = capture({ campaign_id: "syn_c", junk: "1" }, { now: new Date("2026-02-01T00:00:00Z"), landingPath: "/b" });
    const c = capture({ campaign_id: "syn_d" });
    assert.equal(attributionFingerprint(a), attributionFingerprint(b));
    assert.notEqual(attributionFingerprint(a), attributionFingerprint(c));
  });
});
