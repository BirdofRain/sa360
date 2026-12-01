import assert from "node:assert/strict";
import test from "node:test";

import { NATIVE_FUNNEL_PUBLIC_RENDERING_FLAG } from "@sa360/shared";

import { resolveAdminCocRouteGate } from "../admin-coc-route-gate.ts";
import { isNativeFunnelPublicRenderingEnabled } from "./native-funnel-flag.ts";
import { isNativeFunnelAllowedPath, isPublicHostnameAllowedPath } from "./marketing-paths.ts";
import { parsePublishedNativeFunnel } from "./published-native-funnel-payload.ts";

test("the public rendering flag is off for anything but the exact string true", () => {
  for (const raw of [undefined, "", "false", "1", "TRUE", " true", "yes"]) {
    assert.equal(isNativeFunnelPublicRenderingEnabled(raw), false, `flag opened for ${String(raw)}`);
  }
  assert.equal(isNativeFunnelPublicRenderingEnabled("true"), true);
});

test("the flag name is the one the API reads", () => {
  assert.equal(NATIVE_FUNNEL_PUBLIC_RENDERING_FLAG, "SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED");
});

test("native funnel paths are not allowed while the flag is off", () => {
  assert.equal(isNativeFunnelAllowedPath("/f/vet-mortgage-protection", false), false);
  assert.equal(isNativeFunnelAllowedPath("/f/vet-mortgage-protection", true), true);
  assert.equal(isNativeFunnelAllowedPath("/f/vet-mortgage-protection/", true), true);
  assert.equal(isNativeFunnelAllowedPath("/f/Vet Mortgage", true), false);
  assert.equal(isNativeFunnelAllowedPath("/f/../admin", true), false);
});

test("the public marketing hostname allowlist is unchanged with the flag off", () => {
  assert.equal(isPublicHostnameAllowedPath("/get-started"), true);
  assert.equal(isPublicHostnameAllowedPath("/portal/leads"), true);
  assert.equal(isPublicHostnameAllowedPath("/lead-inventory"), false);
  assert.equal(isPublicHostnameAllowedPath("/f/vet-mortgage-protection"), false);
});

test("the password gate still challenges /f/{slug} while the flag is off", () => {
  const base = {
    adminPasswordConfigured: true,
    hasAdminSession: false,
    clientPortalLiveConfigured: false,
    hasValidPortalSession: false,
  } as const;
  const dark = resolveAdminCocRouteGate({
    ...base,
    pathname: "/f/vet-mortgage-protection",
    nativeFunnelPublicRenderingEnabled: false,
  });
  assert.notEqual(dark.kind, "allow");

  const lit = resolveAdminCocRouteGate({
    ...base,
    pathname: "/f/vet-mortgage-protection",
    nativeFunnelPublicRenderingEnabled: true,
  });
  assert.equal(lit.kind, "allow");
});

test("existing /get-started gating is untouched by the native funnel flag", () => {
  for (const enabled of [false, true]) {
    const decision = resolveAdminCocRouteGate({
      pathname: "/get-started",
      adminPasswordConfigured: true,
      hasAdminSession: false,
      clientPortalLiveConfigured: false,
      hasValidPortalSession: false,
      nativeFunnelPublicRenderingEnabled: enabled,
    });
    assert.equal(decision.kind, "allow");
  }
});

function publishedPayload(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    contractVersion: "native_funnel_v1",
    funnel: {
      slug: "vet-mortgage-protection",
      publicRoute: "/f/vet-mortgage-protection",
      name: "Vet mortgage protection",
      templateKey: "lal_scheduling_offer",
      publishedRevisionNumber: 4,
      publishedAt: "2026-11-30T12:00:00.000Z",
      content: {
        headline: "Protect the mortgage",
        subheadline: "For veterans and their families",
        bodyCopy: ["No medical exam for most applicants."],
        ctaLabel: "Check eligibility",
      },
      leadDeliveryEnabled: false,
      attribution: {
        contractVersion: "native_funnel_v1",
        provider: "sa360_hosted",
        sourceFunnelId: "sf_native_1",
        sourceCampaignId: "sa360_funnel:vet-mortgage-protection",
        publicRoute: "/f/vet-mortgage-protection",
        countsAvailable: false,
      },
      ...overrides,
    },
  };
}

test("a published payload renders only when it matches the contract", () => {
  const parsed = parsePublishedNativeFunnel(publishedPayload());
  assert.ok(parsed);
  assert.equal(parsed.publishedRevisionNumber, 4);
  assert.equal(parsed.templateKey, "lal_scheduling_offer");
});

test("a payload is refused when it carries no published revision", () => {
  assert.equal(parsePublishedNativeFunnel(publishedPayload({ publishedRevisionNumber: 0 })), null);
  assert.equal(parsePublishedNativeFunnel(publishedPayload({ publishedRevisionNumber: null })), null);
});

test("a payload claiming lead delivery is on never renders", () => {
  assert.equal(parsePublishedNativeFunnel(publishedPayload({ leadDeliveryEnabled: true })), null);
});

test("a 404 body, a wrong contract, and markup content all render nothing", () => {
  assert.equal(parsePublishedNativeFunnel({ ok: false, error: "not_found" }), null);
  assert.equal(parsePublishedNativeFunnel({ ok: true, contractVersion: "other", funnel: {} }), null);
  assert.equal(
    parsePublishedNativeFunnel(
      publishedPayload({
        content: {
          headline: "<img src=x onerror=alert(1)>",
          subheadline: "",
          bodyCopy: [],
          ctaLabel: "Go",
        },
      })
    ),
    null
  );
});

test("a route that disagrees with its own slug is refused", () => {
  assert.equal(parsePublishedNativeFunnel(publishedPayload({ publicRoute: "/f/other-funnel" })), null);
});
