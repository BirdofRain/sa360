import test from "node:test";
import assert from "node:assert/strict";
import {
  DEMO_REQUIRED_PATH_PARTIAL_SUCCESS_SUMMARY,
  deriveLiveCanaryRunStatus,
  getLiveCanaryStepRequirementFlags,
  incompleteRequiredSteps,
  isRequiredDeliveryPathComplete,
  liveCanaryRunSummaryForStatus,
} from "./ghl-live-canary-step-requirements.js";
import type { GhlAdapterPlanContext } from "./ghl-delivery-adapter.types.js";

test("getLiveCanaryStepRequirementFlags defaults optional post-contact steps", () => {
  const flags = getLiveCanaryStepRequirementFlags({ plan: {} as never, rule: null });
  assert.equal(flags.ownerRequired, false);
  assert.equal(flags.workflowRequired, false);
  assert.equal(flags.stampRequired, false);
});

test("deriveLiveCanaryRunStatus fails when opportunity creation fails", () => {
  const flags = getLiveCanaryStepRequirementFlags({ plan: {} as never, rule: null });
  const status = deriveLiveCanaryRunStatus({
    stepOutcomes: [
      { stepType: "create_or_update_contact", status: "succeeded" },
      { stepType: "add_tags", status: "succeeded" },
      { stepType: "create_or_update_opportunity", status: "failed" },
    ],
    flags,
    contactIdGhl: "contact_1",
    opportunityConfigured: true,
  });
  assert.equal(status, "failed");
});

test("deriveLiveCanaryRunStatus partial success when required path ok and owner optional_failed", () => {
  const flags = getLiveCanaryStepRequirementFlags({ plan: {} as never, rule: null });
  const stepOutcomes = [
    { stepType: "create_or_update_contact", status: "succeeded" },
    { stepType: "stamp_custom_fields", status: "skipped" },
    { stepType: "add_tags", status: "succeeded" },
    { stepType: "create_or_update_opportunity", status: "succeeded" },
    { stepType: "assign_owner", status: "optional_failed" },
    { stepType: "start_workflow", status: "optional_failed" },
  ];
  assert.equal(
    deriveLiveCanaryRunStatus({
      stepOutcomes,
      flags,
      contactIdGhl: "contact_1",
      opportunityConfigured: true,
    }),
    "partial_success"
  );
  assert.equal(
    liveCanaryRunSummaryForStatus("partial_success", isRequiredDeliveryPathComplete(stepOutcomes, true)),
    DEMO_REQUIRED_PATH_PARTIAL_SUCCESS_SUMMARY
  );
});

test("destination flags can require owner assignment failures", () => {
  const ctx = {
    plan: {} as GhlAdapterPlanContext["plan"],
    rule: null,
    destinationFieldMapping: {
      sa360CustomFieldIdMapJson: {},
      customFieldStampRequired: false,
      ownerAssignmentRequired: true,
      workflowStartRequired: false,
    },
  } satisfies GhlAdapterPlanContext;
  const flags = getLiveCanaryStepRequirementFlags(ctx);
  const status = deriveLiveCanaryRunStatus({
    stepOutcomes: [
      { stepType: "create_or_update_contact", status: "succeeded" },
      { stepType: "add_tags", status: "succeeded" },
      { stepType: "create_or_update_opportunity", status: "succeeded" },
      { stepType: "assign_owner", status: "failed" },
    ],
    flags,
    contactIdGhl: "contact_1",
    opportunityConfigured: true,
  });
  assert.equal(status, "failed");
});

test("deriveLiveCanaryRunStatus partial success when custom fields partial_success", () => {
  const flags = getLiveCanaryStepRequirementFlags({ plan: {} as never, rule: null });
  const status = deriveLiveCanaryRunStatus({
    stepOutcomes: [
      { stepType: "create_or_update_contact", status: "succeeded" },
      { stepType: "stamp_custom_fields", status: "partial_success" },
      { stepType: "add_tags", status: "succeeded" },
      { stepType: "create_or_update_opportunity", status: "succeeded" },
    ],
    flags,
    contactIdGhl: "contact_1",
    opportunityConfigured: true,
  });
  assert.equal(status, "partial_success");
});

function requiredWorkflowCtx(): GhlAdapterPlanContext {
  return {
    plan: {} as GhlAdapterPlanContext["plan"],
    rule: null,
    destinationFieldMapping: {
      sa360CustomFieldIdMapJson: {},
      customFieldStampRequired: false,
      ownerAssignmentRequired: false,
      workflowStartRequired: true,
    },
  } satisfies GhlAdapterPlanContext;
}

test("a required workflow blocked before send fails the run instead of reporting partial success", () => {
  const flags = getLiveCanaryStepRequirementFlags(requiredWorkflowCtx());
  const stepOutcomes = [
    { stepType: "create_or_update_contact", status: "succeeded" },
    { stepType: "add_tags", status: "succeeded" },
    { stepType: "create_or_update_opportunity", status: "succeeded" },
    { stepType: "start_workflow", status: "skipped" },
  ];
  assert.deepEqual(incompleteRequiredSteps(stepOutcomes, flags), ["start_workflow"]);
  assert.equal(
    deriveLiveCanaryRunStatus({
      stepOutcomes,
      flags,
      contactIdGhl: "contact_1",
      opportunityConfigured: true,
    }),
    "failed"
  );
});

test("a required workflow step that was never recorded fails the run", () => {
  const flags = getLiveCanaryStepRequirementFlags(requiredWorkflowCtx());
  const status = deriveLiveCanaryRunStatus({
    stepOutcomes: [
      { stepType: "create_or_update_contact", status: "succeeded" },
      { stepType: "add_tags", status: "succeeded" },
    ],
    flags,
    contactIdGhl: "contact_1",
    opportunityConfigured: false,
  });
  assert.equal(status, "failed");
});

test("an optional workflow that was skipped still reports partial success", () => {
  const flags = getLiveCanaryStepRequirementFlags({ plan: {} as never, rule: null });
  const stepOutcomes = [
    { stepType: "create_or_update_contact", status: "succeeded" },
    { stepType: "add_tags", status: "succeeded" },
    { stepType: "start_workflow", status: "skipped" },
  ];
  assert.deepEqual(incompleteRequiredSteps(stepOutcomes, flags), []);
  assert.equal(
    deriveLiveCanaryRunStatus({
      stepOutcomes,
      flags,
      contactIdGhl: "contact_1",
      opportunityConfigured: false,
    }),
    "partial_success"
  );
});

test("a required custom field stamp skipped for a missing field map fails the run", () => {
  const flags = getLiveCanaryStepRequirementFlags({
    plan: {} as GhlAdapterPlanContext["plan"],
    rule: null,
    destinationFieldMapping: {
      sa360CustomFieldIdMapJson: {},
      customFieldStampRequired: true,
      ownerAssignmentRequired: false,
      workflowStartRequired: false,
    },
  } satisfies GhlAdapterPlanContext);
  const status = deriveLiveCanaryRunStatus({
    stepOutcomes: [
      { stepType: "create_or_update_contact", status: "succeeded" },
      { stepType: "stamp_custom_fields", status: "skipped" },
      { stepType: "add_tags", status: "succeeded" },
    ],
    flags,
    contactIdGhl: "contact_1",
    opportunityConfigured: false,
  });
  assert.equal(status, "failed");
});

test("a required owner assignment left incomplete does not pass as delivered", () => {
  const flags = getLiveCanaryStepRequirementFlags({
    plan: {} as GhlAdapterPlanContext["plan"],
    rule: null,
    destinationFieldMapping: {
      sa360CustomFieldIdMapJson: {},
      customFieldStampRequired: false,
      ownerAssignmentRequired: true,
      workflowStartRequired: false,
    },
  } satisfies GhlAdapterPlanContext);
  const status = deriveLiveCanaryRunStatus({
    stepOutcomes: [
      { stepType: "create_or_update_contact", status: "succeeded" },
      { stepType: "add_tags", status: "succeeded" },
      { stepType: "assign_owner", status: "skipped" },
    ],
    flags,
    contactIdGhl: "contact_1",
    opportunityConfigured: false,
  });
  assert.equal(status, "failed");
});

test("the failure summary names the required operation that did not complete", () => {
  const summary = liveCanaryRunSummaryForStatus("failed", true, ["start_workflow"]);
  assert.match(summary, /required workflow enrollment did not complete/);
  assert.match(summary, /not delivered/);
  assert.equal(liveCanaryRunSummaryForStatus("failed", false, []), "Live canary delivery failed.");
});
