import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";
import React from "react";
import { prerender } from "react-dom/static";

import type { ClientCutoverReadinessReport } from "@/lib/clients/cutover-readiness-types";

/**
 * Composed Client Detail page, including its async diagnostics region and the
 * advanced client panel. Legacy delivery messaging must stay inside Legacy
 * delivery diagnostics, and GHL destination readiness must appear once.
 */

const ALLOWLIST_WARNING =
  "Legacy approve-delivery and bulk live-canary: this client/location is not on SA360_DIRECT_DELIVERY_ALLOWED_*. Confirmed-source-association GHL delivery and Company Sheets campaign delivery do not use these lists.";

let reportFixture: ClientCutoverReadinessReport | null;
let Page: typeof import("./page").default;

const client = {
  clientAccountId: "morgan",
  clientDisplayName: "Morgan",
  status: "active",
  portalEnabled: false,
  portalDisplayName: null,
  portalLoginEmail: null,
  primaryNicheKeys: [],
  primaryProductTypes: [],
  notes: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ghlDestination: {
    destinationSubaccountIdGhl: "LOC_MORGAN",
    locationName: "Morgan GHL",
    ghlConnectionStatus: "connected",
    snapshotInstalled: false,
    requiredFieldsInstalled: false,
  },
  routingRules: [],
  destinationReadiness: {
    readyForShadow: true,
    readyForDirectCanary: true,
    readinessStatus: "ready_for_shadow",
    blockers: [],
    warnings: [],
    missingConfig: [],
    recommendedNextAction: "GoHighLevel destination configuration is complete.",
    checklist: [
      { key: "oauth_connected", label: "OAuth connected", complete: true },
      { key: "direct_canary", label: "Destination ready for direct canary", complete: true },
    ],
  },
  activeRoutingRuleCount: 0,
};

const moduleLoader = module as unknown as {
  _load: (request: string, parent: NodeModule, isMain: boolean) => unknown;
};
const originalLoad = moduleLoader._load;
const noopActions = new Proxy({}, { get: () => async () => ({ ok: false, error: "unused" }) });
moduleLoader._load = function (request, parent, isMain) {
  if (request === "next/navigation") {
    return {
      useRouter: () => ({ refresh() {}, push() {} }),
      usePathname: () => "/clients/morgan",
      useSearchParams: () => new URLSearchParams(),
      notFound: () => {
        throw new Error("notFound");
      },
    };
  }
  if (request.startsWith("@/app/actions/")) return noopActions;
  if (request === "@/lib/admin-api/server") {
    return {
      isAdminApiConfigured: () => true,
      isNativeClientSetupEnabled: () => false,
      fetchAdminClientDetail: async () => ({ data: { ok: true, item: client }, error: null }),
      fetchAdminClientSetup: async () => ({ data: null, error: null, status: 0 }),
      fetchAdminClientCutoverReadiness: async () =>
        reportFixture
          ? { data: { ok: true, report: reportFixture }, error: null, status: 200 }
          : { data: null, error: "unavailable", status: 502 },
    };
  }
  if (request === "@/lib/admin-api/source-funnels-server") {
    return { fetchAdminClientSourceFunnels: async () => ({ data: { items: [] }, error: null }) };
  }
  if (request === "@/lib/admin-api/campaign-inventory-server") {
    return { fetchAdminClientCampaignInventory: async () => ({ data: null, error: "unavailable" }) };
  }
  if (request === "@/lib/admin-api/client-onboarding-v2") {
    return { fetchOnboardingSummary: async () => null };
  }
  if (request === "@/lib/admin-api/company-google-sheets") {
    const unavailable = async () => ({ ok: false, error: "unavailable" });
    return {
      fetchCompanyGoogleConnection: unavailable,
      fetchCompanySheetsDestination: unavailable,
      fetchCompanySheetsDispatch: unavailable,
      listCompanyClientSpreadsheets: unavailable,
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

function report(overrides: Partial<ClientCutoverReadinessReport> = {}): ClientCutoverReadinessReport {
  return {
    clientAccountId: "morgan",
    clientDisplayName: "Morgan",
    status: "active",
    generatedAt: "2026-12-09T15:00:00.000Z",
    overallStatus: "not_ready",
    sections: [],
    blockers: ["No active routing rule maps a master source to this client."],
    warnings: [ALLOWLIST_WARNING],
    manualNextSteps: [
      "Create an active routing rule for this client.",
      "Run a live canary for one test lead from the Direct Delivery Demo page (manual operator step).",
    ],
    legacyDelivery: { applicability: "unknown", reason: "No delivery model is recorded for this client." },
    deliveryPaths: { ghlAssociation: { selected: false }, companySheets: { selected: false } },
    ...overrides,
  };
}

async function renderClientDetail(): Promise<HTMLElement> {
  const element = await Page({ params: Promise.resolve({ clientAccountId: "morgan" }) });
  const { prelude } = await prerender(element);
  const html = await new Response(prelude).text();
  const container = document.createElement("div");
  container.innerHTML = html;
  return container;
}

function outsideLegacy(container: HTMLElement): string {
  const clone = container.cloneNode(true) as HTMLElement;
  clone.querySelector('[data-testid="legacy-delivery-diagnostics"]')?.remove();
  return clone.textContent ?? "";
}

test("Client Detail keeps the legacy status, allowlist warning, and canary steps out of the main page for an unknown delivery model", async () => {
  reportFixture = report();
  const container = await renderClientDetail();
  assert.match(container.textContent ?? "", /Morgan/);

  const legacy = container.querySelector<HTMLDetailsElement>('[data-testid="legacy-delivery-diagnostics"]');
  assert.ok(legacy, "legacy diagnostics are rendered");
  assert.equal(legacy.open, false);
  assert.match(legacy.textContent ?? "", /Legacy delivery diagnostics/);
  assert.match(legacy.textContent ?? "", /1 legacy blocker\(s\), 1 legacy warning\(s\)/);

  const outside = outsideLegacy(container).toLowerCase();
  for (const leaked of ["not ready", "sa360_direct_delivery_allowed", "live canary", "0 active of 0", "direct delivery demo"]) {
    assert.equal(outside.includes(leaked), false, `"${leaked}" appears outside Legacy delivery diagnostics`);
  }
});

test("Client Detail shows destination readiness once and has no snapshot checkboxes or mapping tables", async () => {
  reportFixture = report({
    legacyDelivery: { applicability: "not_applicable", reason: "This client uses confirmed-source-association GHL delivery." },
    deliveryPaths: { ghlAssociation: { selected: true }, companySheets: { selected: false } },
  });
  const container = await renderClientDetail();
  const text = container.textContent ?? "";
  assert.equal(text.includes("Snapshot installed"), false);
  assert.equal(text.includes("SA360 core field mapping"), false);
  assert.equal(text.includes("Option mapping"), false);
  assert.equal(container.querySelectorAll("table").length, 0);
  assert.equal(
    (text.match(/OAuth connected/g) ?? []).length,
    0,
    "the destination checklist is not repeated on Client Detail"
  );
  assert.match(text, /Destination configuration/);
  assert.match(text, /Configured/);
  assert.match(text, /Configure delivery/);
  assert.equal(container.querySelector<HTMLDetailsElement>('[data-testid="legacy-delivery-diagnostics"]')?.open, false);
});

test("Client Detail opens legacy diagnostics when a master-source routing rule applies", async () => {
  reportFixture = report({
    overallStatus: "ready_for_shadow",
    blockers: [],
    legacyDelivery: { applicability: "applies", reason: "An active routing rule maps a master source to this client." },
  });
  const container = await renderClientDetail();
  const legacy = container.querySelector<HTMLDetailsElement>('[data-testid="legacy-delivery-diagnostics"]');
  assert.ok(legacy);
  assert.equal(legacy.hasAttribute("open"), true);
  assert.match(legacy.textContent ?? "", /Ready for shadow/);
});
