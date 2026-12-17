import assert from "node:assert/strict";
import test from "node:test";

import type { ClientDeliveryConfigSummary } from "./delivery-config-types.ts";
import { describeDestinationStatus, destinationConfigurationComplete } from "./ghl-destination-status.ts";

function checklist(incomplete: string[] = []) {
  return [
    "oauth_connected",
    "client_linked",
    "probe_healthy",
    "pipeline",
    "ready_for_simulation",
    "direct_canary",
  ].map((key) => ({ key, label: key, complete: !incomplete.includes(key) }));
}

function summary(overrides: Record<string, unknown> = {}): ClientDeliveryConfigSummary {
  return {
    clientAccountId: "morgan",
    clientDisplayName: "Morgan",
    locationId: "LOC",
    locationName: "Morgan",
    connection: { connectionStatus: "connected" },
    ghlDestination: { destinationSubaccountIdGhl: "LOC" },
    destinationReadiness: {
      readyForDirectCanary: true,
      blockers: [],
      warnings: [],
      recommendedNextAction: "GoHighLevel destination configuration is complete.",
      checklist: checklist(),
    },
    liveAuthorized: false,
    locationMismatch: false,
    issueCodes: [],
    ...overrides,
  } as unknown as ClientDeliveryConfigSummary;
}

test("a healthy destination is configured and unauthorized live delivery does not make it unhealthy", () => {
  const status = describeDestinationStatus(summary());
  assert.equal(status.state, "configured");
  assert.deepEqual(status.attention, []);
  assert.equal(status.liveAuthorization, "not_authorized");
  assert.equal(status.action, null);
  assert.equal(status.checklist.some((item) => item.key === "direct_canary" || item.key === "ready_for_simulation"), false);
});

test("live authorization is reported separately and is unknown on an older API payload", () => {
  assert.equal(describeDestinationStatus(summary({ liveAuthorized: true })).liveAuthorization, "authorized");
  assert.equal(describeDestinationStatus(summary({ liveAuthorized: undefined })).liveAuthorization, "unknown");
  assert.equal(describeDestinationStatus(summary({ liveAuthorized: true })).state, "configured");
});

test("the delivery path comes from the saved selection and is absent when none is recorded", () => {
  const both = describeDestinationStatus(summary(), {
    ghlAssociation: { selected: true },
    companySheets: { selected: true },
  });
  assert.equal(both.deliveryPath, "Confirmed-source-association GoHighLevel delivery and Company Sheets campaign delivery");
  assert.equal(describeDestinationStatus(summary(), null).deliveryPath, null);
  assert.equal(
    describeDestinationStatus(summary(), { ghlAssociation: { selected: false }, companySheets: { selected: false } }).deliveryPath,
    null
  );
});

test("a revoked connection surfaces its blocker, next action, and reconnect link", () => {
  const status = describeDestinationStatus(
    summary({
      connection: { connectionStatus: "revoked" },
      issueCodes: ["oauth_revoked"],
      destinationReadiness: {
        readyForDirectCanary: false,
        blockers: ["OAuth connection is revoked."],
        warnings: [],
        recommendedNextAction: "Reconnect the GHL location via OAuth.",
        checklist: checklist(["oauth_connected"]),
      },
    })
  );
  assert.equal(status.state, "needs_attention");
  assert.deepEqual(status.attention, ["OAuth connection is revoked."]);
  assert.equal(status.nextAction, "Reconnect the GHL location via OAuth.");
  assert.deepEqual(status.action, { label: "Reconnect the GHL location", href: "/ghl-connections" });
});

test("an unlinked client is not configured and points at linking a location", () => {
  const status = describeDestinationStatus(
    summary({
      locationId: null,
      connection: null,
      ghlDestination: null,
      destinationReadiness: null,
      issueCodes: ["location_unlinked"],
    })
  );
  assert.equal(status.state, "not_configured");
  assert.deepEqual(status.attention, ["No GHL location is linked to this client."]);
  assert.match(status.nextAction, /Connect or link a GHL location/);
  assert.equal(status.action?.href, "/ghl-connections");
});

test("a probe that has not run is the next action even when nothing else is wrong", () => {
  const status = describeDestinationStatus(
    summary({
      issueCodes: ["probe_required"],
      destinationReadiness: {
        readyForDirectCanary: false,
        blockers: [],
        warnings: ["Run a probe before discovering configuration."],
        recommendedNextAction: "Run a probe before discovering configuration.",
        checklist: checklist(["probe_healthy"]),
      },
    })
  );
  assert.equal(status.state, "needs_attention");
  assert.equal(status.nextAction, "Run a probe before discovering configuration.");
  assert.deepEqual(status.attention, ["Run a probe before discovering configuration."]);
});

test("a location mismatch is a blocker even when the saved destination is otherwise complete", () => {
  const status = describeDestinationStatus(summary({ locationMismatch: true }));
  assert.equal(status.state, "needs_attention");
  assert.match(status.attention[0] ?? "", /does not match the saved client destination/);
});

test("configuration completeness needs a readiness record with no blocker", () => {
  assert.equal(destinationConfigurationComplete(null), false);
  assert.equal(destinationConfigurationComplete(summary().destinationReadiness), true);
  assert.equal(
    destinationConfigurationComplete({ ...summary().destinationReadiness!, blockers: ["x"] }),
    false
  );
});
