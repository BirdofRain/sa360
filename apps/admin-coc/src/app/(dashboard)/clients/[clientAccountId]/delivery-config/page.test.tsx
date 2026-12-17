import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";

import type { ClientCutoverReadinessReport } from "@/lib/clients/cutover-readiness-types";
import type { ClientDeliveryConfigSummary } from "@/lib/clients/delivery-config-types";

/**
 * Composed Client Detail delivery-config page. Every child panel renders, so a
 * panel that reintroduces the legacy allowlist, routing-rule, or canary
 * messaging outside Legacy delivery diagnostics fails here.
 */

const ALLOWLIST_WARNING =
  "Legacy approve-delivery and bulk live-canary: this client/location is not on SA360_DIRECT_DELIVERY_ALLOWED_*. Confirmed-source-association GHL delivery and Company Sheets campaign delivery do not use these lists.";
const ROUTING_BLOCKER = "No active routing rule maps a master source to this client.";
const CANARY_STEP = "Run a live canary for one test lead from the Direct Delivery Demo page (manual operator step).";

let summaryFixture: ClientDeliveryConfigSummary;
let reportFixture: ClientCutoverReadinessReport | null;
let Page: typeof import("./page").default;

const moduleLoader = module as unknown as {
  _load: (request: string, parent: NodeModule, isMain: boolean) => unknown;
};
const originalLoad = moduleLoader._load;
moduleLoader._load = function (request, parent, isMain) {
  if (request === "next/navigation") {
    return {
      useRouter: () => ({ refresh() {} }),
      notFound: () => {
        throw new Error("notFound");
      },
    };
  }
  if (request === "@/app/actions/ghl-connections") return { probeGhlConnectionAction: async () => ({ ok: false }) };
  if (request === "@/app/actions/ghl-config") return {};
  if (request === "@/lib/admin-api/server") {
    return {
      isAdminApiConfigured: () => true,
      fetchAdminClientDeliveryConfig: async () => ({ data: { ok: true, ...summaryFixture }, error: null }),
      fetchAdminClientCutoverReadiness: async () =>
        reportFixture
          ? { data: { ok: true, report: reportFixture }, error: null, status: 200 }
          : { data: null, error: "unavailable", status: 502 },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

test.before(async () => {
  ({ default: Page } = await import("./page"));
});

test.after(() => {
  moduleLoader._load = originalLoad;
});

test.afterEach(() => cleanup());

function connection(overrides: Record<string, unknown> = {}) {
  return {
    id: "conn_1",
    clientAccountId: "morgan",
    locationId: "LOC_MORGAN",
    locationName: "Morgan GHL",
    connectionStatus: "connected",
    lastProbeAt: "2026-12-09T15:00:00.000Z",
    lastError: null,
    ...overrides,
  };
}

function checklist(overrides: Record<string, boolean> = {}) {
  return [
    ["oauth_connected", "OAuth connected"],
    ["client_linked", "Client linked to GHL location"],
    ["probe_healthy", "Probe healthy"],
    ["pipeline", "Pipeline configured"],
    ["workflow", "Workflow configured or tag-trigger fallback"],
    ["ready_for_simulation", "Destination ready for simulation"],
    ["direct_canary", "Destination ready for direct canary"],
  ].map(([key, label]) => ({ key, label, complete: overrides[key] ?? true }));
}

function summary(overrides: Record<string, unknown> = {}): ClientDeliveryConfigSummary {
  return {
    clientAccountId: "morgan",
    clientDisplayName: "Morgan",
    locationId: "LOC_MORGAN",
    locationName: "Morgan GHL",
    connection: connection(),
    ghlDestination: {
      destinationSubaccountIdGhl: "LOC_MORGAN",
      opportunityCreationEnabled: false,
      sourceAttributeFieldMapJson: { age: { ghlFieldKey: "age_id", requirement: "optional" } },
      snapshotInstalled: false,
      requiredFieldsInstalled: false,
    },
    destinationReadiness: {
      readyForShadow: true,
      readyForDirectCanary: true,
      readinessStatus: "ready_for_shadow",
      blockers: [],
      warnings: [],
      missingConfig: [],
      recommendedNextAction: "GoHighLevel destination configuration is complete.",
      checklist: checklist(),
    },
    liveAuthorized: false,
    locationMismatch: false,
    issueCodes: [],
    discoverySummary: null,
    ...overrides,
  } as unknown as ClientDeliveryConfigSummary;
}

function report(overrides: Partial<ClientCutoverReadinessReport> = {}): ClientCutoverReadinessReport {
  return {
    clientAccountId: "morgan",
    clientDisplayName: "Morgan",
    status: "active",
    generatedAt: "2026-12-09T15:00:00.000Z",
    overallStatus: "not_ready",
    sections: [
      {
        key: "client_account",
        label: "Client account",
        complete: true,
        items: [{ key: "client_exists", label: "Client account exists", complete: true, detail: "morgan" }],
      },
      {
        key: "ghl_destination",
        label: "GHL destination",
        complete: true,
        items: checklist().map((item) => ({ ...item })),
      },
      {
        key: "routing_rules",
        label: "Routing rules",
        complete: false,
        items: [
          { key: "active_rule_exists", label: "At least one active routing rule", complete: false, detail: "0 active of 0 total" },
          { key: "rule_master_source", label: "Master lead source mapped", complete: false, detail: "no master source" },
        ],
      },
      {
        key: "environment",
        label: "Legacy approve-delivery / bulk live-canary",
        complete: false,
        items: [
          {
            key: "destination_allowlisted",
            label: "Client/location on the legacy approve-delivery / bulk live-canary allowlist",
            complete: false,
            detail: "not on the legacy allowlist",
          },
        ],
      },
    ],
    blockers: [ROUTING_BLOCKER],
    warnings: [ALLOWLIST_WARNING, "Portal access is not enabled (manual go-live step)."],
    manualNextSteps: ["Create an active routing rule for this client.", CANARY_STEP],
    legacyDelivery: {
      applicability: "not_applicable",
      reason: "This client uses confirmed-source-association GHL delivery.",
    },
    deliveryPaths: { ghlAssociation: { selected: true }, companySheets: { selected: false } },
    ...overrides,
  };
}

async function renderPage() {
  const element = await Page({
    params: Promise.resolve({ clientAccountId: "morgan" }),
    searchParams: Promise.resolve({}),
  });
  return render(element);
}

function diagnostics(container: HTMLElement): HTMLDetailsElement {
  const node = container.querySelector<HTMLDetailsElement>('[data-testid="legacy-delivery-diagnostics"]');
  assert.ok(node, "Legacy delivery diagnostics section is rendered");
  return node;
}

function textOutsideLegacyDiagnostics(container: HTMLElement): string {
  const clone = container.cloneNode(true) as HTMLElement;
  clone.querySelector('[data-testid="legacy-delivery-diagnostics"]')?.remove();
  return clone.textContent ?? "";
}

function assertNoLegacyLeakOutside(container: HTMLElement) {
  const outside = textOutsideLegacyDiagnostics(container);
  for (const leaked of [
    "Not ready",
    "SA360_DIRECT_DELIVERY_ALLOWED",
    "allowlist",
    "routing rule",
    "routing-rule",
    "live canary",
    "canary",
    "0 active of 0",
    "Direct Delivery Demo",
  ]) {
    assert.equal(outside.toLowerCase().includes(leaked.toLowerCase()), false, `"${leaked}" appears in the main setup flow`);
  }
}

function assertNoSnapshotOrDuplicateControls(container: HTMLElement) {
  const text = container.textContent ?? "";
  assert.equal(text.includes("Snapshot installed"), false);
  assert.equal(text.includes("SA360 core field mapping"), false);
  assert.equal(text.includes("Core logical key"), false);
  assert.equal(text.includes("Option mapping"), false);
  assert.equal(text.includes("Mark required SA360 fields installed"), false);
  assert.equal(container.querySelectorAll('input[type="checkbox"]').length, 0, "no snapshot or install checkboxes");
  assert.equal(container.querySelectorAll("table").length, 0, "no core-field or dropdown-option tables before mappings are opened");
  const mappings = Array.from(container.querySelectorAll("details")).find((node) =>
    node.textContent?.includes("Survey field mappings")
  );
  assert.ok(mappings, "survey mappings stay available");
  assert.equal(mappings.open, false, "survey mappings are collapsed by default");
  assert.equal(
    screen.getAllByText("OAuth connected").length,
    1,
    "the GHL configuration checklist is rendered exactly once"
  );
  assert.equal(container.querySelectorAll('[data-testid="ghl-destination-readiness"]').length, 1);
}

test("healthy confirmed-source GHL client outside the legacy allowlist sees one configured destination and no legacy warning", async () => {
  summaryFixture = summary();
  reportFixture = report();
  const { container } = await renderPage();

  const card = screen.getByTestId("ghl-destination-readiness");
  assert.match(card.textContent ?? "", /Configured/);
  assert.match(card.textContent ?? "", /Nothing needs attention/);
  assert.match(screen.getByTestId("ghl-destination-next-action").textContent ?? "", /No configuration action needed/);
  assert.match(screen.getByTestId("ghl-delivery-path").textContent ?? "", /Confirmed-source-association GoHighLevel delivery/);
  assert.match(
    screen.getByTestId("ghl-live-authorization").textContent ?? "",
    /Not authorized yet\. This is separate from the configuration above/
  );

  assertNoLegacyLeakOutside(container);
  assertNoSnapshotOrDuplicateControls(container);

  const legacy = diagnostics(container);
  assert.equal(legacy.open, false, "legacy diagnostics are collapsed for a client the legacy model does not describe");
  assert.match(legacy.textContent ?? "", /Not applicable to this client's delivery path/);
  assert.match(legacy.textContent ?? "", /not on SA360_DIRECT_DELIVERY_ALLOWED_\*/);
  assert.equal(legacy.querySelector('[data-testid="ghl-destination-configuration-readiness"]'), null);
  assert.equal(legacy.textContent?.includes("Not ready"), false, "no Not ready badge for a non-legacy client");
});

test("a client authorized for live GHL delivery reports authorization separately from configuration", async () => {
  summaryFixture = summary({ liveAuthorized: true });
  reportFixture = report();
  const { container } = await renderPage();
  assert.match(screen.getByTestId("ghl-live-authorization").textContent ?? "", /Authorized\. Live delivery is on/);
  assert.match(screen.getByTestId("ghl-destination-readiness").textContent ?? "", /Configured/);
  assertNoLegacyLeakOutside(container);
});

test("Company Sheets campaign delivery is not shown the legacy allowlist, routing rule, or canary guidance", async () => {
  summaryFixture = summary();
  reportFixture = report({
    legacyDelivery: { applicability: "not_applicable", reason: "This client uses Company Sheets campaign delivery." },
    deliveryPaths: { ghlAssociation: { selected: false }, companySheets: { selected: true } },
  });
  const { container } = await renderPage();
  assert.match(screen.getByTestId("ghl-delivery-path").textContent ?? "", /Company Sheets campaign delivery/);
  assertNoLegacyLeakOutside(container);
  assertNoSnapshotOrDuplicateControls(container);
  assert.equal(diagnostics(container).open, false);
});

test("unknown applicability with zero routing rules keeps routing, allowlist, and canary guidance in the collapsed section", async () => {
  summaryFixture = summary();
  reportFixture = report({
    legacyDelivery: { applicability: "unknown", reason: "No delivery model is recorded for this client." },
    deliveryPaths: { ghlAssociation: { selected: false }, companySheets: { selected: false } },
  });
  const { container } = await renderPage();
  assertNoLegacyLeakOutside(container);
  assertNoSnapshotOrDuplicateControls(container);
  assert.equal(screen.queryByTestId("ghl-delivery-path"), null);
  const legacy = diagnostics(container);
  assert.equal(legacy.open, false);
  assert.match(legacy.textContent ?? "", /Applicability is unknown/);
  assert.match(legacy.textContent ?? "", /A missing routing rule is not treated as proof that routing is unnecessary/);
  assert.match(legacy.textContent ?? "", /0 active of 0 total/);
  assert.equal(legacy.textContent?.includes("Not ready"), false);
});

test("an explicit legacy approve-delivery client keeps its allowlist check visible and enforced in the open section", async () => {
  summaryFixture = summary();
  reportFixture = report({
    overallStatus: "ready_for_shadow",
    blockers: [],
    warnings: [ALLOWLIST_WARNING],
    manualNextSteps: [CANARY_STEP],
    legacyDelivery: { applicability: "applies", reason: "An active routing rule maps a master source to this client." },
    deliveryPaths: { ghlAssociation: { selected: false }, companySheets: { selected: false } },
    sections: [
      {
        key: "routing_rules",
        label: "Routing rules",
        complete: true,
        items: [
          { key: "active_rule_exists", label: "At least one active routing rule", complete: true, detail: "1 active of 1 total" },
          { key: "rule_master_source", label: "Master lead source mapped", complete: true, detail: "lal_master_vet" },
        ],
      },
      {
        key: "environment",
        label: "Legacy approve-delivery / bulk live-canary",
        complete: false,
        items: [
          {
            key: "destination_allowlisted",
            label: "Client/location on the legacy approve-delivery / bulk live-canary allowlist",
            complete: false,
            detail: "not on the legacy allowlist",
          },
        ],
      },
    ],
  });
  const { container } = await renderPage();
  const legacy = diagnostics(container);
  assert.equal(legacy.open, true, "the legacy section opens when the legacy model applies");
  assert.match(legacy.textContent ?? "", /Applies to legacy master-source routing/);
  assert.match(legacy.textContent ?? "", /not on SA360_DIRECT_DELIVERY_ALLOWED_\*/);
  assert.match(legacy.textContent ?? "", /not on the legacy allowlist/);
  assert.match(legacy.textContent ?? "", /Run a live canary for one test lead/);
  assert.match(legacy.textContent ?? "", /Ready for shadow/);
  assertNoSnapshotOrDuplicateControls(container);
});

test("a genuinely broken GHL connection shows its blocker and next action once, in the destination card", async () => {
  summaryFixture = summary({
    connection: connection({ connectionStatus: "revoked", lastError: null }),
    destinationReadiness: {
      readyForShadow: true,
      readyForDirectCanary: false,
      readinessStatus: "not_ready",
      blockers: ["OAuth connection is revoked.", "GHL connection is missing or not connected."],
      warnings: [],
      missingConfig: ["ghlConnectionStatus"],
      recommendedNextAction: "Reconnect the GHL location via OAuth.",
      checklist: checklist({ oauth_connected: false, probe_healthy: false }),
    },
    issueCodes: ["oauth_revoked"],
  });
  reportFixture = report({
    blockers: ["Destination: OAuth connection is revoked.", "Destination: GHL connection is missing or not connected.", ROUTING_BLOCKER],
    manualNextSteps: ["Resolve destination readiness blockers on the client delivery-config page.", CANARY_STEP],
  });
  const { container } = await renderPage();

  const card = screen.getByTestId("ghl-destination-readiness");
  assert.match(card.textContent ?? "", /Needs attention/);
  assert.match(screen.getByTestId("ghl-destination-attention").textContent ?? "", /OAuth connection is revoked\./);
  assert.match(screen.getByTestId("ghl-destination-next-action").textContent ?? "", /Reconnect the GHL location via OAuth\./);
  const reconnect = screen.getByRole("link", { name: "Reconnect the GHL location" });
  assert.equal(reconnect.getAttribute("href"), "/ghl-connections");

  assert.equal(
    (container.textContent?.match(/OAuth connection is revoked/g) ?? []).length,
    1,
    "the connection blocker is not repeated by the legacy report"
  );
  assertNoLegacyLeakOutside(container);
});

test("a destination blocked on a missing pipeline names the incomplete step and the next action", async () => {
  summaryFixture = summary({
    destinationReadiness: {
      readyForShadow: true,
      readyForDirectCanary: false,
      readinessStatus: "needs_config",
      blockers: [],
      warnings: [],
      missingConfig: ["destinationPipelineIdGhl"],
      recommendedNextAction: "Complete destination configuration for this GHL location.",
      checklist: checklist({ pipeline: false }),
    },
  });
  reportFixture = report();
  const { container } = await renderPage();
  assert.match(screen.getByTestId("ghl-destination-attention").textContent ?? "", /Pipeline configured is not complete/);
  assert.match(screen.getByTestId("ghl-destination-next-action").textContent ?? "", /Complete destination configuration/);
  assertNoLegacyLeakOutside(container);
});

test("the destination card still answers when the legacy report cannot be loaded", async () => {
  summaryFixture = summary();
  reportFixture = null;
  const { container } = await renderPage();
  assert.match(screen.getByTestId("ghl-destination-readiness").textContent ?? "", /Configured/);
  assert.equal(container.querySelector('[data-testid="legacy-delivery-diagnostics"]'), null);
  assert.equal(screen.queryByTestId("ghl-delivery-path"), null);
  assertNoLegacyLeakOutside(container);
});
