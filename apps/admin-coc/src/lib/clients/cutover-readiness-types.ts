export type CutoverChecklistItem = {
  key: string;
  label: string;
  complete: boolean;
  detail?: string;
};

export type CutoverSectionKey =
  | "client_account"
  | "ghl_destination"
  | "routing_rules"
  | "portal_access"
  | "delivery_readiness"
  | "environment";

export type CutoverReadinessSection = {
  key: CutoverSectionKey;
  label: string;
  complete: boolean;
  items: CutoverChecklistItem[];
};

export type ClientCutoverOverallStatus =
  | "not_ready"
  | "ready_for_shadow"
  | "ready_for_live_review"
  | "blocked";

export type LegacyDeliveryApplicabilityValue = "applies" | "not_applicable" | "unknown";

export type ClientCutoverLegacyDelivery = {
  applicability: LegacyDeliveryApplicabilityValue;
  reason: string;
};

export type ClientCutoverDeliveryPaths = {
  ghlAssociation: { selected: boolean };
  companySheets: { selected: boolean };
};

export type ClientCutoverReadinessReport = {
  clientAccountId: string;
  clientDisplayName: string;
  status: string;
  generatedAt: string;
  overallStatus: ClientCutoverOverallStatus;
  sections: CutoverReadinessSection[];
  blockers: string[];
  warnings: string[];
  manualNextSteps: string[];
  /** Absent on payloads from an API that predates the field. */
  legacyDelivery?: ClientCutoverLegacyDelivery;
  deliveryPaths?: ClientCutoverDeliveryPaths;
};

export type ClientCutoverReadinessResponse = {
  ok: boolean;
  report: ClientCutoverReadinessReport;
};
