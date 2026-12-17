import assert from "node:assert/strict";
import test from "node:test";

import {
  FUNNEL_DUPLICATION_FORBIDDEN,
  FUNNEL_MANAGEMENT_CONTRACT_VERSION,
  classifyFunnelHosting,
  funnelManagementCatalogEnabled,
  funnelManagementCapabilities,
  planFunnelDuplication,
  projectFunnelManagementView,
  type FunnelDuplicationInput,
} from "./funnel-management.ts";

const SOURCE: FunnelDuplicationInput = {
  sourceFunnelId: "src_funnel_sample",
  hosting: "leadcapture_hosted",
  templateRef: "leadcapture:quiz",
  contentRef: "landing_content_v1:aged-vet-leads",
  scheduling: {
    schedulingUrl: "https://calendar.example/book",
    ctaEnabled: true,
    ctaLabel: "Schedule a call",
  },
  presentation: {
    headline: "Veteran mortgage protection",
    subheadline: "A short plain-text line",
    ctaLabel: "Get a quote",
  },
  publicRoute: "https://go.example.com/learn-original",
  providerFunnelId: "00000000-0000-4000-8000-000000000001",
  requestedPublicRoute: "https://go.example.com/learn-copy",
  existingPublicRoutes: ["go.example.com/learn-original"],
};

test("catalog flag is exact true", () => {
  assert.equal(funnelManagementCatalogEnabled("true"), true);
  assert.equal(funnelManagementCatalogEnabled("TRUE"), false);
  assert.equal(funnelManagementCatalogEnabled("1"), false);
  assert.equal(funnelManagementCatalogEnabled(undefined), false);
});

test("hosting classification preserves provider boundaries", () => {
  assert.equal(classifyFunnelHosting("leadcapture_io"), "leadcapture_hosted");
  assert.equal(classifyFunnelHosting("sa360_hosted"), "sa360_hosted");
  assert.equal(classifyFunnelHosting("facebook"), "unmanaged_provider");
});

test("duplication copies supported drafts and never the live identity", () => {
  const plan = planFunnelDuplication(SOURCE);
  assert.equal(plan.contractVersion, FUNNEL_MANAGEMENT_CONTRACT_VERSION);
  assert.equal(plan.executable, false);
  assert.equal(plan.lifecycle, "draft");
  assert.equal(plan.publiclyAccessible, false);
  assert.equal(plan.leadDeliveryActive, false);
  assert.equal(plan.publishesAutomatically, false);
  assert.equal(plan.providerFunnelId, null);
  assert.equal(plan.publicRoute, "go.example.com/learn-copy");
  assert.equal(plan.copied.templateRef, "leadcapture:quiz");
  assert.equal(plan.copied.contentRef, "landing_content_v1:aged-vet-leads");
  assert.deepEqual(plan.copied.schedulingDraft, {
    schedulingUrl: "https://calendar.example/book",
    ctaEnabled: true,
    ctaLabel: "Schedule a call",
  });
  assert.equal(plan.copied.presentation.headline, "Veteran mortgage protection");
  assert.equal(plan.blockers.includes("provider_provisioning_required"), true);
  assert.deepEqual(plan.forbidden, FUNNEL_DUPLICATION_FORBIDDEN);
  assert.equal(JSON.stringify(plan).includes(SOURCE.providerFunnelId!), false);
});

test("duplication refuses the original route, unsafe copy, and credential-shaped refs", () => {
  const plan = planFunnelDuplication({
    ...SOURCE,
    templateRef: "javascript:alert(1)",
    contentRef: "<script>",
    scheduling: {
      schedulingUrl: "javascript:alert(1)",
      ctaEnabled: true,
      ctaLabel: "<b>Book</b>",
    },
    presentation: { headline: "Hello <img>", subheadline: "ok", ctaLabel: "Go" },
    requestedPublicRoute: "http://user:pass@go.example.com/learn-original?utm=1",
  });
  assert.equal(plan.publicRoute, null);
  assert.equal(plan.copied.templateRef, null);
  assert.equal(plan.copied.contentRef, null);
  assert.equal(plan.copied.schedulingDraft, null);
  assert.equal(plan.copied.presentation.headline, undefined);
  assert.equal(plan.copied.presentation.subheadline, "ok");
  assert.equal(plan.publiclyAccessible, false);
  assert.equal(plan.providerFunnelId, null);
  for (const code of [
    "template_ref_rejected",
    "content_ref_rejected",
    "scheduling_url_rejected",
    "presentation_field_rejected",
    "route_unsafe",
    "provider_provisioning_required",
  ]) {
    assert.equal(plan.blockers.includes(code), true, code);
  }
  assert.equal(JSON.stringify(plan).includes("alert"), false);
  assert.equal(JSON.stringify(plan).includes("user:pass"), false);
});

test("a requested route that matches the source or an existing route is not allocated", () => {
  const same = planFunnelDuplication({
    ...SOURCE,
    requestedPublicRoute: "go.example.com/learn-original",
  });
  assert.equal(same.publicRoute, null);
  assert.equal(same.blockers.includes("same_as_source"), true);

  const taken = planFunnelDuplication({
    ...SOURCE,
    requestedPublicRoute: "https://go.example.com/learn-other/",
    existingPublicRoutes: ["https://go.example.com/learn-other"],
  });
  assert.equal(taken.publicRoute, null);
  assert.equal(taken.blockers.includes("not_unique"), true);
});

test("an SA360 duplicate stays on /f and does not become publicly accessible", () => {
  const plan = planFunnelDuplication({
    ...SOURCE,
    hosting: "sa360_hosted",
    publicRoute: "/f/original-offer",
    requestedPublicRoute: "/f/copied-offer",
    existingPublicRoutes: ["/f/original-offer", "/get-started"],
  });
  assert.equal(plan.publicRoute, "/f/copied-offer");
  assert.equal(plan.publiclyAccessible, false);
  assert.equal(plan.blockers.includes("funnel_scoped_persistence_required"), true);
  assert.equal(plan.providerFunnelId, null);

  const reserved = planFunnelDuplication({
    ...SOURCE,
    hosting: "sa360_hosted",
    publicRoute: "/f/original-offer",
    requestedPublicRoute: "/get-started",
    existingPublicRoutes: [],
  });
  assert.equal(reserved.publicRoute, null);
  assert.equal(reserved.blockers.includes("route_invalid"), true);
});

test("registry projection does not invent a pixel id or performance counts", () => {
  const view = projectFunnelManagementView({
    sourceFunnelId: "sf_1",
    provider: "leadcapture_io",
    providerFunnelId: null,
    parentUrlKey: "go.example.com/learn-one",
    pageSlug: "learn-one",
    observedFunnelName: "Example funnel",
    associationStatus: "confirmed",
    originClientAccountId: "client_1",
  });
  assert.equal(view.hosting, "leadcapture_hosted");
  assert.equal(view.lifecycle, "unmanaged_observed");
  assert.equal(view.publiclyManagedBySa360, false);
  assert.equal(view.attribution.providerPixelId, null);
  assert.equal(view.attribution.countsAvailable, false);
  assert.equal(view.scheduling.appliedHere, false);
  assert.equal(view.content.store, "none");
  const actions = funnelManagementCapabilities("leadcapture_hosted").map((item) => item.action);
  assert.equal(actions.includes("duplicate"), true);
  assert.equal(
    view.capabilities.find((item) => item.action === "duplicate")?.status,
    "held"
  );
});
