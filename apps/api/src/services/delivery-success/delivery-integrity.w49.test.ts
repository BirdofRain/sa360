/**
 * W49 delivery integrity scenarios, end to end across the existing predicates.
 *
 * Each case walks the real chain for one incident shape: the executor derives a
 * run status, the canonical predicate decides whether the customer sees a
 * delivery, the contact predicate decides whether the SMS notice may fire, and
 * the retry disposition decides what a replay is allowed to repeat. Nothing
 * here calls GoHighLevel, Google, or the database.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalGhlDelivery,
  ghlContactReceived,
  type GhlCanonicalInput,
  type GhlCanonicalStep,
  type GhlContactReceivedInput,
} from "./canonical-delivery.js";
import {
  deriveLiveCanaryRunStatus,
  getLiveCanaryStepRequirementFlags,
} from "../ghl-delivery-adapter/ghl-live-canary-step-requirements.js";
import {
  deliveryRetryDisposition,
  retryDecision,
  receiptFromPersistedStep,
} from "../ghl-delivery-adapter/vet-ghl-delivery-contract.js";
import { sheetsEventWriteDisposition } from "../company-sheets-delivery/sheets-event-write-guard.js";
import { clientStatusAllowsUnattendedGhlDelivery } from "../ghl-destination-authorization.js";

const CLIENT = "client_w49";
const OTHER_CLIENT = "client_w49_other";
const LOCATION = "locW49Primary001";
const EVENT = "evt_w49";
const COMPLETED_AT = new Date("2026-11-28T15:00:00.000Z");

function receipt(operation: string, outcome: string, externalId: string | null) {
  return {
    externalCallExecuted: outcome !== "failed_before_send",
    vetOperationReceipt: {
      operation,
      outcome,
      externalId,
      httpStatus: outcome === "completed" ? 200 : null,
      idempotencyKey: `ghl-association:${EVENT}:${operation}`,
    },
  };
}

function step(stepType: string, status: string, externalId: string | null, response: unknown): GhlCanonicalStep {
  return { stepType, status, externalId, responseRedactedJson: response };
}

/** Contact and tags written; the required workflow never left the gate. */
function contactWrittenWorkflowBlocked(): GhlCanonicalStep[] {
  return [
    step("create_or_update_contact", "succeeded", "contact_w49", receipt("contact", "completed", "contact_w49")),
    step("add_tags", "succeeded", null, receipt("tags", "completed", null)),
    step("start_workflow", "skipped", "contact_w49", {
      ...receipt("workflow", "failed_before_send", null),
      workflowBlocked: true,
    }),
  ];
}

function canonicalInput(overrides: Partial<GhlCanonicalInput> = {}): GhlCanonicalInput {
  return {
    run: {
      id: "run_w49",
      mode: "ongoing_association",
      status: "failed",
      completedAt: COMPLETED_AT,
      destinationClientAccountId: CLIENT,
      idempotencyKey: `ghl-association:${EVENT}`,
    },
    steps: contactWrittenWorkflowBlocked(),
    destination: { clientAccountId: CLIENT, workflowStartRequired: true },
    opportunityConfigured: false,
    intakeSummaryNotesEnabled: false,
    outbox: {
      status: "settled",
      clientAccountId: CLIENT,
      sourceLeadEventId: EVENT,
      externalCallExecuted: true,
      lastError: null,
      liveRunId: "run_w49",
    },
    onboardingTestAttemptId: null,
    onboardingTestAttemptKeys: [],
    ...overrides,
  };
}

function contactInput(overrides: Partial<GhlContactReceivedInput> = {}): GhlContactReceivedInput {
  return {
    run: {
      id: "run_w49",
      mode: "ongoing_association",
      status: "failed",
      completedAt: COMPLETED_AT,
      destinationClientAccountId: CLIENT,
      destinationSubaccountIdGhl: LOCATION,
      idempotencyKey: `ghl-association:${EVENT}`,
    },
    steps: contactWrittenWorkflowBlocked(),
    destination: { clientAccountId: CLIENT, locationIdGhl: LOCATION },
    outbox: {
      status: "settled",
      clientAccountId: CLIENT,
      sourceLeadEventId: EVENT,
      destinationLocationIdGhl: LOCATION,
      liveRunId: "run_w49",
    },
    sourceLead: { id: EVENT, bulkImportId: null, bulkImportRowId: null, sourceType: "lead_form" },
    onboardingTestAttemptId: null,
    onboardingTestAttemptKeys: [],
    ...overrides,
  };
}

const requiredWorkflowFlags = getLiveCanaryStepRequirementFlags({
  plan: {} as never,
  rule: null,
  destinationFieldMapping: {
    sa360CustomFieldIdMapJson: {},
    customFieldStampRequired: false,
    ownerAssignmentRequired: false,
    workflowStartRequired: true,
  },
});

test("partial delivery: a written contact with a blocked required workflow is not a delivery", () => {
  const steps = contactWrittenWorkflowBlocked().map((item) => ({ stepType: item.stepType, status: item.status }));
  assert.equal(
    deriveLiveCanaryRunStatus({
      stepOutcomes: steps,
      flags: requiredWorkflowFlags,
      contactIdGhl: "contact_w49",
      opportunityConfigured: false,
    }),
    "failed"
  );

  const verdict = canonicalGhlDelivery(canonicalInput());
  assert.equal(verdict.canonical, false);
  assert.ok(verdict.reasons.includes("workflow_not_enrolled"), verdict.reasons.join(","));
  assert.ok(verdict.reasons.includes("status_failed"), verdict.reasons.join(","));
  assert.ok(verdict.reasons.includes("operation_outcome_failed_before_send"), verdict.reasons.join(","));

  // The contact write still stands on its own, so the lead-received SMS keeps
  // its evidence and is not silenced by the workflow failure.
  const contact = ghlContactReceived(contactInput());
  assert.deepEqual(contact.reasons, []);
  assert.equal(contact.received, true);
  assert.equal(contact.contactId, "contact_w49");
});

test("workflow failure: a required workflow rejected over the wire is not a delivery", () => {
  const steps = [
    step("create_or_update_contact", "succeeded", "contact_w49", receipt("contact", "completed", "contact_w49")),
    step("add_tags", "succeeded", null, receipt("tags", "completed", null)),
    step("start_workflow", "failed", "contact_w49", receipt("workflow", "rejected", null)),
  ];
  const verdict = canonicalGhlDelivery(canonicalInput({ steps }));
  assert.equal(verdict.canonical, false);
  assert.ok(verdict.reasons.includes("workflow_not_enrolled"), verdict.reasons.join(","));
  assert.ok(verdict.reasons.includes("operation_outcome_rejected"), verdict.reasons.join(","));
  assert.equal(
    deriveLiveCanaryRunStatus({
      stepOutcomes: steps.map((item) => ({ stepType: item.stepType, status: item.status })),
      flags: requiredWorkflowFlags,
      contactIdGhl: "contact_w49",
      opportunityConfigured: false,
    }),
    "failed"
  );
});

test("missing opportunity: a configured opportunity with no step is not a delivery", () => {
  const steps = [
    step("create_or_update_contact", "succeeded", "contact_w49", receipt("contact", "completed", "contact_w49")),
    step("add_tags", "succeeded", null, receipt("tags", "completed", null)),
    step("start_workflow", "succeeded", "contact_w49", receipt("workflow", "completed", "contact_w49")),
  ];
  const verdict = canonicalGhlDelivery(
    canonicalInput({
      run: {
        id: "run_w49",
        mode: "ongoing_association",
        status: "succeeded",
        completedAt: COMPLETED_AT,
        destinationClientAccountId: CLIENT,
        idempotencyKey: `ghl-association:${EVENT}`,
      },
      steps,
      opportunityConfigured: true,
    })
  );
  assert.equal(verdict.canonical, false);
  assert.deepEqual(verdict.reasons, ["opportunity_not_written"]);
});

test("duplicate retry: a resumed run repeats only the operation that never completed", () => {
  const stepRuns = contactWrittenWorkflowBlocked().map((item) => ({
    stepType: item.stepType,
    status: item.status,
    externalId: item.externalId ?? null,
    errorCode: item.stepType === "start_workflow" ? "workflow_blocked" : null,
    responseRedactedJson: item.responseRedactedJson,
  }));

  assert.equal(deliveryRetryDisposition({ status: "failed", stepRuns }), "resume");

  const decisions = Object.fromEntries(
    stepRuns.map((item) => [item.stepType, retryDecision(receiptFromPersistedStep(item))])
  );
  assert.equal(decisions.create_or_update_contact, "skip_completed");
  assert.equal(decisions.add_tags, "skip_completed");
  assert.equal(decisions.start_workflow, "execute");

  // A run that did reach delivery is never replayed, so a retry cannot write a
  // second contact or enroll a second time.
  const delivered = stepRuns.map((item) =>
    item.stepType === "start_workflow"
      ? { ...item, status: "succeeded", errorCode: null, responseRedactedJson: receipt("workflow", "completed", "contact_w49") }
      : item
  );
  assert.equal(deliveryRetryDisposition({ status: "succeeded", stepRuns: delivered }), "hold");
  assert.equal(deliveryRetryDisposition({ status: "partial_success", stepRuns: delivered }), "hold");
});

test("duplicate retry: an ambiguous remote outcome is held rather than repeated", () => {
  const stepRuns = [
    {
      stepType: "create_or_update_contact",
      status: "failed",
      externalId: null,
      errorCode: "http_500",
      responseRedactedJson: receipt("contact", "ambiguous", null),
    },
  ];
  assert.equal(deliveryRetryDisposition({ status: "failed", stepRuns }), "hold");
  assert.equal(retryDecision(receiptFromPersistedStep(stepRuns[0]!)), "hold_ambiguous");
});

test("cross-tenant isolation: another tenant's run or outbox cannot satisfy this lead", () => {
  const crossRun = canonicalGhlDelivery(
    canonicalInput({ destination: { clientAccountId: OTHER_CLIENT, workflowStartRequired: true } })
  );
  assert.ok(crossRun.reasons.includes("client_mismatch"), crossRun.reasons.join(","));

  const crossOutbox = ghlContactReceived(
    contactInput({
      outbox: {
        status: "settled",
        clientAccountId: OTHER_CLIENT,
        sourceLeadEventId: EVENT,
        destinationLocationIdGhl: LOCATION,
        liveRunId: "run_w49",
      },
    })
  );
  assert.equal(crossOutbox.received, false);
  assert.ok(crossOutbox.reasons.includes("outbox_client_mismatch"), crossOutbox.reasons.join(","));

  const crossLocation = ghlContactReceived(
    contactInput({ destination: { clientAccountId: CLIENT, locationIdGhl: "locW49Other00002" } })
  );
  assert.equal(crossLocation.received, false);
  assert.ok(crossLocation.reasons.includes("location_mismatch"), crossLocation.reasons.join(","));
});

test("duplicate retry: a second Sheets job for the same event cannot append again", () => {
  const written = [
    { id: "job_written", idempotencyKey: `lead:${CLIENT}:${EVENT}`, status: "succeeded", rowsWritten: 1, appendStartedAt: new Date() },
  ];
  assert.equal(sheetsEventWriteDisposition(written, `campaign:${CLIENT}:${EVENT}`), "already_written");

  const crashWindow = [
    { id: "job_uncertain", idempotencyKey: `lead:${CLIENT}:${EVENT}`, status: "uncertain", rowsWritten: 0, appendStartedAt: new Date() },
  ];
  assert.equal(sheetsEventWriteDisposition(crashWindow, `campaign:${CLIENT}:${EVENT}`), "hold");

  const neverSent = [
    { id: "job_never_sent", idempotencyKey: `lead:${CLIENT}:${EVENT}`, status: "failed", rowsWritten: 0, appendStartedAt: null },
  ];
  assert.equal(sheetsEventWriteDisposition(neverSent, `campaign:${CLIENT}:${EVENT}`), "clear");
});

test("paused client: the execution gate and the diagnostics classifier refuse the same statuses", () => {
  // Agreement is the point. When the classifier refuses a status the gate
  // allows, a settlement with no run reads as deliberate for a client that
  // would in fact have been delivered to, and the gap never reaches an
  // operator.
  assert.equal(clientStatusAllowsUnattendedGhlDelivery("active"), true);
  assert.equal(clientStatusAllowsUnattendedGhlDelivery("onboarding"), true);
  assert.equal(clientStatusAllowsUnattendedGhlDelivery("paused"), false);
  assert.equal(clientStatusAllowsUnattendedGhlDelivery("archived"), false);
  assert.equal(clientStatusAllowsUnattendedGhlDelivery(null), true);
  assert.equal(clientStatusAllowsUnattendedGhlDelivery(" paused "), false);
});
