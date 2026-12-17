/**
 * Allowlist projection of the GHL run diagnostic for the scoped diagnostics credential.
 *
 * The administrator run detail already withholds stored bodies and consumer fields, but it still
 * carries provider identifiers (GHL contact id, location id, workflow, pipeline and stage ids)
 * and bounded free text from LeadConnector. The scoped credential gets neither. Every field below
 * is named explicitly, so a field added to `GhlRunDiagnostic` later is withheld until someone
 * reviews and adds it here.
 */

import type { GhlRunDiagnostic } from "./ghl-run-diagnostic.js";
import { sanitizeCode } from "./sanitize.js";

export type ScopedGhlRunDiagnostic = {
  run: {
    id: string;
    status: string;
    mode: string;
    startedAt: string;
    completedAt: string | null;
    durationMs: number | null;
    workflowStartRequiredRecorded: boolean | null;
    errorCount: number;
    warningCount: number;
  };
  source: { sourceLeadEventId: string | null; leadDeliveryPlanId: string };
  destination: { clientAccountId: string };
  contact: {
    status: string | null;
    externalIdPresent: boolean;
    receiptOutcome: string | null;
    result: GhlRunDiagnostic["contact"]["result"];
  };
  opportunity: {
    stepPresent: boolean;
    status: string | null;
    errorCode: string | null;
    httpStatus: number | null;
    stepExpectedByDestination: boolean | null;
  };
  workflow: {
    stepPresent: boolean;
    status: string | null;
    attempted: boolean;
    result: GhlRunDiagnostic["workflow"]["result"];
    requiredRecorded: boolean | null;
    skipReason: string | null;
    errorCode: string | null;
  };
  steps: Array<{
    order: number;
    stepType: string;
    status: string;
    required: boolean | null;
    requirementSource: string;
    externalCallExecuted: boolean;
    httpStatus: number | null;
    errorCode: string | null;
    externalIdPresent: boolean;
    receiptOutcome: string | null;
    startedAt: string | null;
    completedAt: string | null;
  }>;
  contributors: Array<{
    stepType: string;
    status: string;
    errorCode: string | null;
    required: boolean | null;
    effect: GhlRunDiagnostic["contributors"][number]["effect"];
  }>;
  verdict: {
    canonical: boolean | null;
    canonicalReasons: string[];
    unverifiedReason: string | null;
    contactReceived: boolean;
    contactReceivedReasons: string[];
  };
  retry: {
    disposition: GhlRunDiagnostic["retry"]["disposition"];
    automaticRetryPending: boolean;
    outbox: {
      status: string;
      outcome: string | null;
      attemptCount: number;
      externalCallExecuted: boolean;
      availableAt: string;
      executingAt: string | null;
      settledAt: string | null;
    } | null;
  };
  destinationConfig: {
    locationMatchesRun: boolean | null;
    accountStatus: string | null;
    workflowTriggerMode: string;
    workflowStartRequired: boolean;
    ownerAssignmentRequired: boolean;
    customFieldStampRequired: boolean;
    opportunityCreationEnabled: boolean;
    lalAiBot1VetWebform: boolean;
    opportunityStepExpected: boolean;
    snapshotInstalled: boolean;
    requiredFieldsInstalled: boolean;
    connectionStatus: string | null;
    deliveryMode: string;
    deliveryEnabled: boolean;
    clientCutoverApproved: boolean;
    internalApprovalStatus: string;
    persistedLive: boolean;
    configChangedSinceRun: boolean | null;
  } | null;
  evidence: GhlRunDiagnostic["evidence"];
  redaction: {
    providerIdentifiersIncluded: false;
    providerFreeTextIncluded: false;
    scope: "diagnostics_read";
  };
};

const codes = (values: readonly string[]): string[] =>
  values.map((value) => sanitizeCode(value)).filter((value): value is string => value !== null);

export function projectGhlRunDiagnosticForScopedKey(diagnostic: GhlRunDiagnostic): ScopedGhlRunDiagnostic {
  const config = diagnostic.destinationConfig;
  const outbox = diagnostic.retry.outbox;
  return {
    run: {
      id: diagnostic.run.id,
      status: diagnostic.run.status,
      mode: diagnostic.run.mode,
      startedAt: diagnostic.run.startedAt,
      completedAt: diagnostic.run.completedAt,
      durationMs: diagnostic.run.durationMs,
      workflowStartRequiredRecorded: diagnostic.run.workflowStartRequiredRecorded,
      errorCount: diagnostic.run.errors.length,
      warningCount: diagnostic.run.warnings.length,
    },
    source: {
      sourceLeadEventId: diagnostic.source.sourceLeadEventId,
      leadDeliveryPlanId: diagnostic.source.leadDeliveryPlanId,
    },
    destination: { clientAccountId: diagnostic.destination.clientAccountId },
    contact: {
      status: diagnostic.contact.status,
      externalIdPresent: diagnostic.contact.externalId !== null,
      receiptOutcome: diagnostic.contact.receiptOutcome,
      result: diagnostic.contact.result,
    },
    opportunity: {
      stepPresent: diagnostic.opportunity.stepPresent,
      status: diagnostic.opportunity.status,
      errorCode: sanitizeCode(diagnostic.opportunity.errorCode),
      httpStatus: diagnostic.opportunity.httpStatus,
      stepExpectedByDestination: diagnostic.opportunity.stepExpectedByDestination,
    },
    workflow: {
      stepPresent: diagnostic.workflow.stepPresent,
      status: diagnostic.workflow.status,
      attempted: diagnostic.workflow.attempted,
      result: diagnostic.workflow.result,
      requiredRecorded: diagnostic.workflow.requiredRecorded,
      skipReason: sanitizeCode(diagnostic.workflow.skipReason),
      errorCode: sanitizeCode(diagnostic.workflow.errorCode),
    },
    steps: diagnostic.steps.map((step) => ({
      order: step.order,
      stepType: step.stepType,
      status: step.status,
      required: step.required,
      requirementSource: step.requirementSource,
      externalCallExecuted: step.externalCallExecuted,
      httpStatus: step.httpStatus,
      errorCode: sanitizeCode(step.errorCode),
      externalIdPresent: step.externalId !== null,
      receiptOutcome: step.receiptOutcome,
      startedAt: step.startedAt,
      completedAt: step.completedAt,
    })),
    contributors: diagnostic.contributors.map((item) => ({
      stepType: item.stepType,
      status: item.status,
      errorCode: sanitizeCode(item.errorCode),
      required: item.required,
      effect: item.effect,
    })),
    verdict: {
      canonical: diagnostic.verdict.canonical,
      canonicalReasons: codes(diagnostic.verdict.canonicalReasons),
      unverifiedReason: sanitizeCode(diagnostic.verdict.unverifiedReason),
      contactReceived: diagnostic.verdict.contactReceived,
      contactReceivedReasons: codes(diagnostic.verdict.contactReceivedReasons),
    },
    retry: {
      disposition: diagnostic.retry.disposition,
      automaticRetryPending: diagnostic.retry.automaticRetryPending,
      outbox: outbox
        ? {
            status: outbox.status,
            outcome: outbox.outcome,
            attemptCount: outbox.attemptCount,
            externalCallExecuted: outbox.externalCallExecuted,
            availableAt: outbox.availableAt,
            executingAt: outbox.executingAt,
            settledAt: outbox.settledAt,
          }
        : null,
    },
    destinationConfig: config
      ? {
          locationMatchesRun: config.locationMatchesRun,
          accountStatus: config.accountStatus,
          workflowTriggerMode: config.workflowTriggerMode,
          workflowStartRequired: config.workflowStartRequired,
          ownerAssignmentRequired: config.ownerAssignmentRequired,
          customFieldStampRequired: config.customFieldStampRequired,
          opportunityCreationEnabled: config.opportunityCreationEnabled,
          lalAiBot1VetWebform: config.lalAiBot1VetWebform,
          opportunityStepExpected: config.opportunityStepExpected,
          snapshotInstalled: config.snapshotInstalled,
          requiredFieldsInstalled: config.requiredFieldsInstalled,
          connectionStatus: config.connectionStatus,
          deliveryMode: config.deliveryMode,
          deliveryEnabled: config.deliveryEnabled,
          clientCutoverApproved: config.clientCutoverApproved,
          internalApprovalStatus: config.internalApprovalStatus,
          persistedLive: config.persistedLive,
          configChangedSinceRun: config.configChangedSinceRun,
        }
      : null,
    evidence: diagnostic.evidence,
    redaction: { providerIdentifiersIncluded: false, providerFreeTextIncluded: false, scope: "diagnostics_read" },
  };
}
