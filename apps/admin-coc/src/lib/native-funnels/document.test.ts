import assert from "node:assert/strict";
import test from "node:test";

import { NATIVE_FUNNEL_DRAFTS_FLAG } from "@sa360/shared";

import { nativeFunnelError, parseNativeFunnelList, parseNativeFunnelView } from "./document.ts";

function view(overrides: Record<string, unknown> = {}) {
  const sourceFunnelId = "sf_native_1";
  return {
    funnel: {
      contractVersion: "native_funnel_v1",
      sourceFunnelId,
      nativeFunnelId: "nf_1",
      name: "Vet mortgage protection",
      slug: "vet-mortgage-protection",
      publicRoute: "/f/vet-mortgage-protection",
      templateKey: "lal_basic_lead_capture",
      lifecycle: "draft",
      revision: 3,
      draft: {
        headline: "Protect the mortgage",
        subheadline: "For veterans and their families",
        bodyCopy: ["No medical exam for most applicants."],
        ctaLabel: "Check eligibility",
      },
      draftUpdatedAt: "2026-11-30T12:00:00.000Z",
      publishedRevisionNumber: null,
      published: null,
      publishedAt: null,
      revisions: [
        {
          revisionNumber: 1,
          kind: "draft_save",
          note: null,
          actor: "ADMIN",
          createdAt: "2026-11-30T11:00:00.000Z",
          restoredFrom: null,
        },
      ],
      leadDeliveryEnabled: false,
      publiclyAccessible: false,
      duplicatedFromSourceFunnelId: null,
      archivedAt: null,
      scheduling: {
        contractVersion: "lal_funnel_operator_settings_v1",
        sourceFunnelId,
        persistence: "delegated_to_b01",
        adminEndpoint: `/admin/v1/funnels/${sourceFunnelId}/operator-settings`,
        storeAvailable: false,
      },
      attribution: {
        contractVersion: "native_funnel_v1",
        provider: "sa360_hosted",
        sourceFunnelId,
        sourceCampaignId: "sa360_funnel:vet-mortgage-protection",
        publicRoute: "/f/vet-mortgage-protection",
        countsAvailable: false,
      },
      ...overrides,
    },
  };
}

test("parses a well-formed native funnel view", () => {
  const parsed = parseNativeFunnelView(view());
  assert.ok(parsed);
  assert.equal(parsed.slug, "vet-mortgage-protection");
  assert.equal(parsed.publicRoute, "/f/vet-mortgage-protection");
  assert.equal(parsed.leadDeliveryEnabled, false);
  assert.equal(parsed.revisions.length, 1);
});

test("refuses a payload from a different contract version", () => {
  assert.equal(parseNativeFunnelView(view({ contractVersion: "native_funnel_v2" })), null);
});

test("refuses a payload that claims lead delivery is on", () => {
  assert.equal(parseNativeFunnelView(view({ leadDeliveryEnabled: true })), null);
});

test("refuses an unknown template, lifecycle, or slug shape", () => {
  assert.equal(parseNativeFunnelView(view({ templateKey: "arbitrary_template" })), null);
  assert.equal(parseNativeFunnelView(view({ lifecycle: "live" })), null);
  assert.equal(parseNativeFunnelView(view({ slug: "Vet Mortgage" })), null);
});

test("refuses scheduling or attribution that belongs to another funnel", () => {
  const strayScheduling = view().funnel.scheduling;
  assert.equal(
    parseNativeFunnelView(view({ scheduling: { ...strayScheduling, sourceFunnelId: "sf_other" } })),
    null
  );
  const strayAttribution = view().funnel.attribution;
  assert.equal(
    parseNativeFunnelView(view({ attribution: { ...strayAttribution, sourceFunnelId: "sf_other" } })),
    null
  );
});

test("refuses markup in stored draft copy rather than rendering it", () => {
  const parsed = parseNativeFunnelView(
    view({
      draft: {
        headline: "<script>alert(1)</script>",
        subheadline: "",
        bodyCopy: [],
        ctaLabel: "Go",
      },
    })
  );
  assert.equal(parsed, null);
});

test("a list refuses wholesale when one entry is malformed", () => {
  const good = view().funnel;
  assert.equal(parseNativeFunnelList({ funnels: [good] })?.length, 1);
  assert.equal(parseNativeFunnelList({ funnels: [good, { ...good, lifecycle: "live" }] }), null);
});

test("a 404 names the drafts flag instead of looking like a missing funnel", () => {
  const failure = nativeFunnelError(404, { error: "native_funnel_drafts_disabled" });
  assert.equal(failure.ok, false);
  assert.match(failure.message, new RegExp(NATIVE_FUNNEL_DRAFTS_FLAG));
});

test("a conflict carries the current revision through to the operator", () => {
  const failure = nativeFunnelError(409, {
    error: "This funnel changed since it was loaded.",
    code: "revision_mismatch",
    revision: 7,
  });
  assert.equal(failure.code, "revision_mismatch");
  assert.equal(failure.revision, 7);
});
