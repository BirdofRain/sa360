import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";

import type { ClientDeliveryConfigSummary } from "@/lib/clients/delivery-config-types";
import type { RoutingRuleGhlConfigSaveBody } from "@/lib/ghl-config/types";

const summary: ClientDeliveryConfigSummary = {
  clientAccountId: "client_1",
  clientDisplayName: "Example client",
  locationId: "location_1",
  locationName: "Example location",
  connection: null,
  ghlDestination: null,
  destinationReadiness: null,
  locationMismatch: false,
  issueCodes: [],
  discoverySummary: null,
};

const destination = {
  destinationSubaccountIdGhl: "location_1",
  opportunityCreationEnabled: false,
  sourceAttributeFieldMapJson: { age: { ghlFieldKey: "age_id", requirement: "optional" } },
};

let savedBody: RoutingRuleGhlConfigSaveBody | undefined;
let Panel: typeof import("./client-delivery-config-panel").ClientDeliveryConfigPanel;

const moduleLoader = module as unknown as {
  _load: (request: string, parent: NodeModule, isMain: boolean) => unknown;
};
const originalLoad = moduleLoader._load;
moduleLoader._load = function (request, parent, isMain) {
  if (request === "next/navigation") return { useRouter: () => ({ refresh() {} }) };
  if (request === "@/app/actions/ghl-connections") return {};
  if (request === "@/app/actions/ghl-config") {
    return {
      discoverGhlLocationConfigAction: async () => ({
        ok: true,
        discovery: {
          location: { name: "Example location" },
          pipelines: [],
          workflows: [],
          users: [],
          errors: [],
          requiredFields: { requiredFieldsInstalled: false },
          customFields: [{ id: "age_id", name: "Vet - Age", fieldKey: "contact.vet_age" }],
        },
      }),
      saveClientGhlConfigAction: async (_clientId: string, body: RoutingRuleGhlConfigSaveBody) => {
        savedBody = body;
        return { ok: true, ghlDestination: destination, destinationReadiness: null };
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

test.before(async () => {
  ({ ClientDeliveryConfigPanel: Panel } = await import("./client-delivery-config-panel"));
});

test.after(() => {
  cleanup();
  moduleLoader._load = originalLoad;
});

test("Client Detail discovers and saves survey mappings without snapshot controls", async () => {
  render(<Panel initialSummary={summary} />);
  const mappings = screen.getByText("Survey field mappings (0 saved)").closest("details");
  assert.equal(mappings?.open, false);
  assert.equal(screen.queryByPlaceholderText("contact.field_key"), null);

  fireEvent.click(screen.getByRole("button", { name: "Discover GHL config" }));
  const save = await screen.findByRole<HTMLButtonElement>("button", { name: "Save destination config" });
  await waitFor(() => assert.equal(save.disabled, false));
  fireEvent.click(save);
  await screen.findByText("Survey field mappings (1 saved)");
  assert.equal(screen.queryByText("Snapshot installed"), null);
  assert.equal(screen.queryByText(/SA360 core field mapping/), null);
  assert.equal(Object.hasOwn(savedBody ?? {}, "snapshotInstalled"), false);
  assert.equal(Object.hasOwn(savedBody ?? {}, "sa360CustomFieldIdMapJson"), false);

  assert.ok(mappings);
  mappings.open = true;
  const age = screen.getByRole<HTMLSelectElement>("combobox", { name: "Destination field for age" });
  assert.equal(age.value, "age_id");
  assert.equal(age.selectedOptions[0]?.textContent, "Vet - Age");
});
