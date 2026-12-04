import type { CampaignRoutingRule, ClientAccount, ClientGhlDestination } from "@prisma/client";
import { isPortalPasswordBound } from "../lib/portal-password.js";
import type { DestinationReadinessAssessment } from "./destination-readiness.service.js";
import {
  presentRoutingRuleWithReadiness,
  type RoutingRuleWithReadinessItem,
} from "./delivery-readiness-admin.present.js";
import { vetWorkflowTriggerProposal } from "./ghl-delivery-adapter/vet-ghl-delivery-contract.js";

export type ClientGhlDestinationDto = {
  id: string;
  clientAccountId: string;
  destinationSubaccountIdGhl: string;
  locationName: string | null;
  ghlConnectionStatus: string | null;
  snapshotInstalled: boolean;
  requiredFieldsInstalled: boolean;
  defaultAssignedUserIdGhl: string | null;
  destinationWorkflowIdGhl: string | null;
  /** How a saved workflow is started. Saving a workflow does not change deliveryEnabled. */
  workflowTriggerMode: string | null;
  /**
   * Direct API is the proposed mode for a new supported configuration.
   * `storedMode` is the row that already exists. COC must not copy
   * `proposedMode` onto that row unless an operator saves it.
   */
  vetWorkflowTriggerProposal: {
    proposedMode: "direct_api";
    storedMode: string | null;
    changesExistingClients: false;
  };
  destinationPipelineIdGhl: string | null;
  destinationPipelineStageIdGhl: string | null;
  pipelineStageContactingIdGhl: string | null;
  pipelineStageAppointmentSetIdGhl: string | null;
  pipelineStageShowedIdGhl: string | null;
  pipelineStageSoldIdGhl: string | null;
  pipelineStageDeadIdGhl: string | null;
  opportunityCreationEnabled: boolean;
  backupSheetEnabled: boolean;
  backupSheetId: string | null;
  deliveryMode: string;
  deliveryEnabled: boolean;
  clientCutoverApproved: boolean;
  internalApprovalStatus: string;
  sourceAttributeFieldMapJson?: unknown;
  sourceEnrichmentPolicyJson?: unknown;
  sourceFieldAliasOverridesJson?: unknown;
  /**
   * Saved SA360 logical key → GoHighLevel custom-field id.
   * This is the stored JSON value. It is not a discovery result and it is not
   * proof that the id is present in a current location snapshot.
   */
  sa360CustomFieldIdMapJson: unknown;
  updatedAt: string;
};

export type ClientAccountListItemDto = {
  clientAccountId: string;
  clientDisplayName: string;
  status: string;
  portalEnabled: boolean;
  primaryNicheKeys: string[];
  primaryProductTypes: string[];
  hasGhlDestination: boolean;
  destinationSubaccountIdGhl: string | null;
  /** Stored GHL location name. Null when no destination row or the name is blank. */
  ghlLocationName: string | null;
  updatedAt: string;
};

export type ClientAccountDetailDto = {
  clientAccountId: string;
  clientDisplayName: string;
  status: string;
  portalEnabled: boolean;
  portalDisplayName: string | null;
  portalLoginEmail: string | null;
  /** True when a per-customer hash is stored. Never includes the hash itself. */
  hasPortalPassword: boolean;
  /** True when a non-expired invite hash is stored. Never includes the token or hash. */
  hasOutstandingPortalInvite: boolean;
  primaryNicheKeys: string[];
  primaryProductTypes: string[];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  ghlDestination: ClientGhlDestinationDto | null;
  routingRules: RoutingRuleWithReadinessItem[];
  destinationReadiness: DestinationReadinessAssessment | null;
  activeRoutingRuleCount: number;
};

function parseStringList(json: unknown): string[] {
  if (!Array.isArray(json)) return [];
  return json.filter((v): v is string => typeof v === "string");
}

export function hasOutstandingPortalInvite(
  row: { portalInviteTokenHash: string | null; portalInviteExpiresAt: Date | null },
  now: Date = new Date()
): boolean {
  return (
    row.portalInviteTokenHash != null &&
    row.portalInviteExpiresAt != null &&
    row.portalInviteExpiresAt.getTime() > now.getTime()
  );
}

export function presentClientGhlDestination(
  dest: ClientGhlDestination
): ClientGhlDestinationDto {
  return {
    id: dest.id,
    clientAccountId: dest.clientAccountId,
    destinationSubaccountIdGhl: dest.destinationSubaccountIdGhl,
    locationName: dest.locationName,
    ghlConnectionStatus: dest.ghlConnectionStatus,
    snapshotInstalled: dest.snapshotInstalled,
    requiredFieldsInstalled: dest.requiredFieldsInstalled,
    defaultAssignedUserIdGhl: dest.defaultAssignedUserIdGhl,
    destinationWorkflowIdGhl: dest.destinationWorkflowIdGhl,
    workflowTriggerMode: dest.workflowTriggerMode,
    vetWorkflowTriggerProposal: vetWorkflowTriggerProposal(dest.workflowTriggerMode),
    destinationPipelineIdGhl: dest.destinationPipelineIdGhl,
    destinationPipelineStageIdGhl: dest.destinationPipelineStageIdGhl,
    pipelineStageContactingIdGhl: dest.pipelineStageContactingIdGhl,
    pipelineStageAppointmentSetIdGhl: dest.pipelineStageAppointmentSetIdGhl,
    pipelineStageShowedIdGhl: dest.pipelineStageShowedIdGhl,
    pipelineStageSoldIdGhl: dest.pipelineStageSoldIdGhl,
    pipelineStageDeadIdGhl: dest.pipelineStageDeadIdGhl,
    opportunityCreationEnabled: dest.opportunityCreationEnabled,
    backupSheetEnabled: dest.backupSheetEnabled,
    backupSheetId: dest.backupSheetId,
    deliveryMode: dest.deliveryMode,
    deliveryEnabled: dest.deliveryEnabled,
    clientCutoverApproved: dest.clientCutoverApproved,
    internalApprovalStatus: dest.internalApprovalStatus,
    sourceAttributeFieldMapJson: dest.sourceAttributeFieldMapJson,
    sourceEnrichmentPolicyJson: dest.sourceEnrichmentPolicyJson,
    sourceFieldAliasOverridesJson: dest.sourceFieldAliasOverridesJson,
    sa360CustomFieldIdMapJson: dest.sa360CustomFieldIdMapJson,
    updatedAt: dest.updatedAt.toISOString(),
  };
}

export function presentClientAccountListItem(
  row: ClientAccount & { ghlDestination: ClientGhlDestination | null }
): ClientAccountListItemDto {
  return {
    clientAccountId: row.clientAccountId,
    clientDisplayName: row.clientDisplayName,
    status: row.status,
    portalEnabled: row.portalEnabled,
    primaryNicheKeys: parseStringList(row.primaryNicheKeys),
    primaryProductTypes: parseStringList(row.primaryProductTypes),
    hasGhlDestination: Boolean(row.ghlDestination),
    destinationSubaccountIdGhl: row.ghlDestination?.destinationSubaccountIdGhl ?? null,
    ghlLocationName: row.ghlDestination?.locationName?.trim() || null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function presentClientAccountDetail(
  row: ClientAccount & { ghlDestination: ClientGhlDestination | null },
  rules: CampaignRoutingRule[],
  destinationReadiness: DestinationReadinessAssessment | null
): ClientAccountDetailDto {
  const destMapping = row.ghlDestination
    ? {
        sa360CustomFieldIdMapJson: row.ghlDestination.sa360CustomFieldIdMapJson,
        customFieldStampRequired: row.ghlDestination.customFieldStampRequired,
        ownerAssignmentRequired: row.ghlDestination.ownerAssignmentRequired,
        workflowStartRequired: row.ghlDestination.workflowStartRequired,
      }
    : null;
  const routingRules = rules.map((rule) =>
    presentRoutingRuleWithReadiness(rule, destMapping)
  );
  return {
    clientAccountId: row.clientAccountId,
    clientDisplayName: row.clientDisplayName,
    status: row.status,
    portalEnabled: row.portalEnabled,
    portalDisplayName: row.portalDisplayName,
    portalLoginEmail: row.portalLoginEmail,
    hasPortalPassword: isPortalPasswordBound(row.portalPasswordHash),
    hasOutstandingPortalInvite: hasOutstandingPortalInvite(row),
    primaryNicheKeys: parseStringList(row.primaryNicheKeys),
    primaryProductTypes: parseStringList(row.primaryProductTypes),
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ghlDestination: row.ghlDestination
      ? presentClientGhlDestination(row.ghlDestination)
      : null,
    routingRules,
    destinationReadiness,
    activeRoutingRuleCount: rules.filter((r) => r.active).length,
  };
}
