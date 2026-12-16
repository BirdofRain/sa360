import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SYNTHETIC_FEX_CONFIG_V1 } from "../config/fixtures/fex-poc.v1.js";
import type { PresentationVariantConfig } from "../config/funnel-config.schema.js";
import { captureFunnelAttribution, type RawQuery } from "./attribution-capture.js";
import { matchPresentationVariant, resolvePresentation, selectPresentationVariantKey } from "./presentation-match.js";

const NOW = new Date("2026-12-14T15:00:00.000Z");
const cap = (query: RawQuery) => captureFunnelAttribution({ query, now: NOW });
const variant = (variantKey: string, match: PresentationVariantConfig["match"]): PresentationVariantConfig => ({
  variantKey,
  match,
  copy: { headline: variantKey },
});

describe("matchPresentationVariant precedence", () => {
  const variants = [
    variant("by-utm", { utm_campaign: "syn_utm" }),
    variant("by-campaign", { campaign_id: "syn_cmp" }),
    variant("by-adset", { adset_id: "syn_set" }),
    variant("by-ad", { ad_id: "syn_ad" }),
  ];

  it("prefers ad_id over adset_id over campaign_id over utm_campaign", () => {
    const all = cap({ utm_campaign: "syn_utm", campaign_id: "syn_cmp", adset_id: "syn_set", ad_id: "syn_ad" });
    assert.equal(matchPresentationVariant(variants, all)?.variantKey, "by-ad");
    const noAd = cap({ utm_campaign: "syn_utm", campaign_id: "syn_cmp", adset_id: "syn_set" });
    assert.equal(matchPresentationVariant(variants, noAd)?.variantKey, "by-adset");
    const noAdset = cap({ utm_campaign: "syn_utm", campaign_id: "syn_cmp" });
    assert.equal(matchPresentationVariant(variants, noAdset)?.variantKey, "by-campaign");
    assert.equal(matchPresentationVariant(variants, cap({ utm_campaign: "syn_utm" }))?.variantKey, "by-utm");
  });

  it("is independent of the order variants are listed in", () => {
    const attribution = cap({ campaign_id: "syn_cmp", ad_id: "syn_ad" });
    assert.equal(matchPresentationVariant([...variants].reverse(), attribution)?.variantKey, "by-ad");
  });

  it("breaks ties by config order", () => {
    const tied = [variant("first", { campaign_id: "syn_cmp" }), variant("second", { campaign_id: "syn_cmp" })];
    assert.equal(matchPresentationVariant(tied, cap({ campaign_id: "syn_cmp" }))?.variantKey, "first");
  });

  it("requires every key of a multi-key match", () => {
    const strict = [variant("both", { campaign_id: "syn_cmp", ad_id: "syn_ad" })];
    assert.equal(matchPresentationVariant(strict, cap({ campaign_id: "syn_cmp" })), null);
    assert.equal(matchPresentationVariant(strict, cap({ campaign_id: "syn_cmp", ad_id: "syn_ad" }))?.variantKey, "both");
  });

  it("returns null for unknown, absent, or dropped values", () => {
    assert.equal(matchPresentationVariant(variants, cap({ campaign_id: "syn_cmp_unknown_99" })), null);
    assert.equal(matchPresentationVariant(variants, cap({})), null);
    assert.equal(matchPresentationVariant(variants, cap({ campaign_id: "{{campaign.id}}" })), null);
  });
});

describe("fex-poc presentation selection (scenarios A to F)", () => {
  const key = (query: RawQuery) => selectPresentationVariantKey(SYNTHETIC_FEX_CONFIG_V1, cap(query));
  const burial: RawQuery = {
    utm_source: "facebook",
    utm_campaign: "syn_fex_burial",
    campaign_id: "syn_cmp_fex_burial_01",
    adset_id: "syn_ads_fex_6079_01",
    ad_id: "syn_ad_fex_burial_v1",
    placement: "fb_feed",
    fbclid: "syn_fbclid_0001",
  };

  it("A: no parameters selects default", () => assert.equal(key({}), "default"));
  it("B: campaign match selects burial-cost", () => assert.equal(key(burial), "burial-cost"));
  it("C: ad-level override beats the campaign", () =>
    assert.equal(key({ ...burial, ad_id: "syn_ad_fex_family_v2" }), "family-protection"));
  it("D: unknown ids select default", () => assert.equal(key({ campaign_id: "syn_cmp_unknown_99" }), "default"));
  it("E: unresolved macros select default", () =>
    assert.equal(key({ campaign_id: "{{campaign.id}}", ad_id: "{{ad.id}}" }), "default"));
  it("F: fbclid alone selects default", () => assert.equal(key({ fbclid: "syn_fbclid_0002" }), "default"));
  it("adset-level variant is selected on its own id", () =>
    assert.equal(key({ adset_id: "syn_ads_fex_8085_02" }), "adset-eighties"));
});

describe("resolvePresentation", () => {
  it("overlays only the fields the variant sets", () => {
    const burial = resolvePresentation(SYNTHETIC_FEX_CONFIG_V1, "burial-cost");
    assert.match(burial.headline, /funeral/);
    const family = resolvePresentation(SYNTHETIC_FEX_CONFIG_V1, "family-protection");
    assert.deepEqual(family.offerBullets, SYNTHETIC_FEX_CONFIG_V1.presentation.default.offerBullets);
  });

  it("falls back to default for unknown variant keys", () => {
    assert.deepEqual(resolvePresentation(SYNTHETIC_FEX_CONFIG_V1, "ghost"), SYNTHETIC_FEX_CONFIG_V1.presentation.default);
    assert.deepEqual(resolvePresentation(SYNTHETIC_FEX_CONFIG_V1, "default"), SYNTHETIC_FEX_CONFIG_V1.presentation.default);
  });
});
