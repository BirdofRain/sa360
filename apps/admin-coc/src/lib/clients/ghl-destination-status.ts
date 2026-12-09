import type { ClientDeliveryConfigSummary } from "@/lib/clients/delivery-config-types";
import type { ClientCutoverDeliveryPaths } from "@/lib/clients/cutover-readiness-types";

/**
 * One reading of "is this client's GoHighLevel destination configured, and what
 * needs attention?" Configuration is separate from authorization to deliver
 * live. Nothing here enables, approves, or delivers anything.
 */

export type DestinationConfigState = "not_configured" | "needs_attention" | "configured";

export type DestinationAttentionAction = { label: string; href: string };

export type DestinationStatus = {
  state: DestinationConfigState;
  label: string;
  /** What needs attention: blockers first, then warnings or incomplete steps when there is no blocker. */
  attention: string[];
  nextAction: string;
  action: DestinationAttentionAction | null;
  checklist: Array<{ key: string; label: string; complete: boolean; detail?: string }>;
  liveAuthorization: "authorized" | "not_authorized" | "unknown";
  deliveryPath: string | null;
};

/** Checklist rows that restate overall readiness instead of one configuration step. */
const DERIVED_CHECKLIST_KEYS = new Set(["ready_for_simulation", "direct_canary"]);

const GHL_CONNECTIONS_HREF = "/ghl-connections";

function deliveryPathLabel(paths: ClientCutoverDeliveryPaths | null | undefined): string | null {
  const selected: string[] = [];
  if (paths?.ghlAssociation.selected) selected.push("Confirmed-source-association GoHighLevel delivery");
  if (paths?.companySheets.selected) selected.push("Company Sheets campaign delivery");
  return selected.length > 0 ? selected.join(" and ") : null;
}

function attentionAction(summary: ClientDeliveryConfigSummary): DestinationAttentionAction | null {
  if (summary.issueCodes.includes("oauth_revoked")) {
    return { label: "Reconnect the GHL location", href: GHL_CONNECTIONS_HREF };
  }
  if (summary.issueCodes.includes("location_unlinked") || !summary.locationId) {
    return { label: "Connect or link a GHL location", href: GHL_CONNECTIONS_HREF };
  }
  if (summary.connection?.connectionStatus === "error") {
    return { label: "View GHL connection", href: GHL_CONNECTIONS_HREF };
  }
  return null;
}

/** Configuration only. Says nothing about authorization to deliver live. */
export function destinationConfigurationComplete(
  readiness: ClientDeliveryConfigSummary["destinationReadiness"]
): boolean {
  return Boolean(readiness) && readiness!.blockers.length === 0 && readiness!.readyForDirectCanary;
}

export function describeDestinationStatus(
  summary: ClientDeliveryConfigSummary,
  paths?: ClientCutoverDeliveryPaths | null
): DestinationStatus {
  const readiness = summary.destinationReadiness;
  const blockers = [...(readiness?.blockers ?? [])];
  if (summary.locationMismatch) {
    blockers.push("The requested location does not match the saved client destination record.");
  }
  if (!summary.locationId && blockers.length === 0) {
    blockers.push("No GHL location is linked to this client.");
  }
  const checklist = (readiness?.checklist ?? []).filter((item) => !DERIVED_CHECKLIST_KEYS.has(item.key));

  let state: DestinationConfigState;
  if (!readiness || !summary.ghlDestination) {
    state = blockers.length > 0 || !summary.locationId ? "not_configured" : "needs_attention";
  } else if (blockers.length > 0 || !destinationConfigurationComplete(readiness)) {
    state = "needs_attention";
  } else {
    state = "configured";
  }

  let nextAction: string;
  if (summary.issueCodes.includes("probe_required")) {
    nextAction = "Run a probe before discovering configuration.";
  } else if (readiness?.recommendedNextAction && state !== "configured") {
    nextAction = readiness.recommendedNextAction;
  } else if (state === "configured") {
    nextAction = "No configuration action needed.";
  } else if (!summary.locationId) {
    nextAction = "Connect or link a GHL location to this client.";
  } else {
    nextAction = "Discover the GHL configuration and save the destination.";
  }

  const attention =
    blockers.length > 0 || state === "configured"
      ? blockers
      : (readiness?.warnings.length ?? 0) > 0
        ? [...(readiness?.warnings ?? [])]
        : checklist.filter((item) => !item.complete).map((item) => `${item.label} is not complete.`);

  return {
    state,
    label:
      state === "configured" ? "Configured" : state === "needs_attention" ? "Needs attention" : "Not configured",
    attention,
    nextAction,
    action: state === "configured" ? null : attentionAction(summary),
    checklist,
    liveAuthorization:
      summary.liveAuthorized === undefined ? "unknown" : summary.liveAuthorized ? "authorized" : "not_authorized",
    deliveryPath: deliveryPathLabel(paths),
  };
}
