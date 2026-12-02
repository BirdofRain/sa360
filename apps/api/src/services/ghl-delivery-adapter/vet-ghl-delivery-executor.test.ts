import test from "node:test";
import assert from "node:assert/strict";
import type { GhlAdapterPlanContext } from "./ghl-delivery-adapter.types.js";
import { executeLiveCanaryGhlSteps } from "./ghl-live-canary-executor.service.js";
import { buildTagRequest } from "./ghl-delivery-request-builders.js";
import { knownWritePlanBlocksAutomationEntry } from "./routing-tag-plan.js";
import type { GhlLiveHttpDeps } from "./ghl-live-transport.js";
import { AUTOMATION_ENTRY_EVENT_TAG, deliveryRetryDisposition, planRoutingTagPreview } from "./vet-ghl-delivery-contract.js";
import { WORKFLOW_TRIGGER_TAG } from "./ghl-workflow-trigger-mode.js";
import {
  enableLiveCanaryRuntimeForTests,
  resetDeliveryRuntimeTestState,
} from "../../test/delivery-runtime-mode-test-helpers.js";
import type { VetOperationReceipt } from "./vet-ghl-delivery-contract.js";

test.afterEach(() => {
  resetDeliveryRuntimeTestState();
});

function arm(): void {
  process.env.GHL_DELIVERY_ADAPTER_MAX_MODE = "live_canary";
  delete process.env.GHL_DELIVERY_ADAPTER_MODE;
  process.env.GHL_PRIVATE_INTEGRATION_TOKEN = "test-token";
  enableLiveCanaryRuntimeForTests();
}

type Call = { method: string; url: string; body: Record<string, unknown> | null };

function depsFrom(handler: (call: Call) => Response): { deps: GhlLiveHttpDeps; calls: Call[] } {
  const calls: Call[] = [];
  const deps: GhlLiveHttpDeps = {
    fetch: async (input, init) => {
      const call: Call = {
        method: init?.method ?? "GET",
        url: String(input),
        body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      };
      calls.push(call);
      return handler(call);
    },
  };
  return { deps, calls };
}

function tagLists(calls: Call[]): string[][] {
  return calls
    .filter((call) => call.url.includes("/tags") && Array.isArray(call.body?.tags))
    .map((call) => call.body?.tags as string[]);
}

function posted(calls: Call[], tag: string): boolean {
  return tagLists(calls).some((tags) => tags.includes(tag));
}

function okHandler(call: Call): Response {
  if (call.url.includes("/contacts/upsert")) {
    return new Response(JSON.stringify({ contact: { id: "contact_existing" } }), { status: 200 });
  }
  if (call.url.includes("/notes")) {
    return new Response(JSON.stringify({ note: { id: "note_1" } }), { status: 200 });
  }
  if (call.url.includes("/opportunities")) {
    return new Response(JSON.stringify({ opportunity: { id: "opp_1" } }), { status: 200 });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}

function makeCtx(overrides?: {
  workflowTriggerMode?: string;
  notes?: boolean;
  idMap?: Record<string, string>;
  enrichment?: GhlAdapterPlanContext["sourceEnrichment"];
}): GhlAdapterPlanContext {
  return {
    plan: {
      id: "plan_vet",
      routingDryRunDecisionId: "dec_1",
      masterClientAccountId: "master_1",
      sourceLeadUid: "lead_vet",
      sourceContactIdGhl: null,
      sourcePhoneE164: "+15551234567",
      sourceEmail: "vet@example.com",
      destinationClientAccountId: "client_dest",
      destinationSubaccountIdGhl: "loc_dest",
      destinationClientDisplayName: null,
      nicheKey: "vet",
      productType: null,
      deliveryMode: "shadow",
      status: "planned",
      planVersion: "1.0",
      generatedAt: new Date(),
      generatedBy: "test",
      summary: null,
      warnings: null,
      lifecycleEventId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      steps: [],
    },
    rule: {
      id: "rule_1",
      masterClientAccountId: "master_1",
      clientAccountId: "client_dest",
      destinationSubaccountIdGhl: "loc_dest",
      destinationWorkflowIdGhl: "wf_1",
      destinationPipelineIdGhl: "pipe_1",
      destinationPipelineStageIdGhl: "stage_1",
      defaultAssignedUserIdGhl: "user_1",
      opportunityCreationEnabled: true,
      nicheKey: "vet",
      sourcePlatform: "meta",
    } as GhlAdapterPlanContext["rule"],
    destinationFieldMapping: {
      sa360CustomFieldIdMapJson: overrides?.idMap ?? {},
      customFieldStampRequired: false,
      ownerAssignmentRequired: false,
      workflowStartRequired: false,
      workflowTriggerMode: overrides?.workflowTriggerMode ?? "tag_trigger",
      intakeSummaryNotesEnabled: overrides?.notes === true,
    },
    sourceEnrichment: overrides?.enrichment,
  };
}

test("executor omits blank natives, writes DOB, and does not post a note by default", async () => {
  arm();
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(
    makeCtx({
      enrichment: {
        sourceAttributes: { date_of_birth: "1955-03-13", age: "71", city: "" },
        enrichmentStatus: "partial",
        automationReadiness: "limited",
        unmappedSourceFieldKeys: [],
        sourceAttributeFieldMap: {},
        sourceEnrichmentPolicy: { intakeSummaryNotesEnabled: false },
        normalizedPayload: {
          routing: { source_intake: { sourceAttributes: { date_of_birth: "1955-03-13", age: "71" } } },
          contact: { city: " ", address1: "" },
        },
        receivedAt: "2026-03-13T12:00:00.000Z",
      },
    }),
    "idem_dob",
    deps,
    { emitLifecycle: async () => {} }
  );
  const upsert = calls.find((call) => call.url.includes("/contacts/upsert"));
  assert.ok(upsert?.body);
  assert.equal(upsert.body.dateOfBirth, "1955-03-13");
  assert.equal(upsert.body.source, "sa360");
  assert.equal("city" in upsert.body, false);
  assert.equal("address1" in upsert.body, false);
  assert.equal("age" in upsert.body, false);
  assert.equal("customFields" in upsert.body, false);
  assert.equal(calls.some((call) => call.url.includes("/notes")), false);
  assert.equal(result.noteResult, "disabled");
  assert.equal(result.contactResult, "upserted");
  assert.equal(posted(calls, AUTOMATION_ENTRY_EVENT_TAG), true);
  const workflowTags = calls.filter((call) => call.url.includes("/tags") && Array.isArray(call.body?.tags) && (call.body.tags as string[]).includes(WORKFLOW_TRIGGER_TAG));
  assert.equal(workflowTags.length, 1);
  assert.equal(workflowTags[0]?.method, "POST");
  const workflow = result.stepOutcomes.find((step) => step.stepType === "start_workflow");
  const response = workflow?.responseRedactedJson as { tagWrite?: string; replacesExistingTags?: boolean };
  assert.equal(response.tagWrite, "add_only");
  assert.equal(response.replacesExistingTags, false);
});

test("direct API enrollment does not add the trigger tag", async () => {
  arm();
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(
    makeCtx({ workflowTriggerMode: "direct_api" }),
    "idem_direct",
    deps,
    { emitLifecycle: async () => {} }
  );
  assert.equal(calls.some((call) => call.url.includes("/workflow/")), true);
  assert.equal(
    calls.some((call) => Array.isArray(call.body?.tags) && (call.body.tags as string[]).includes(WORKFLOW_TRIGGER_TAG)),
    false
  );
  assert.equal(result.workflowResult, "enrolled");
  assert.equal(result.workflowStarted, true);
});

test("duplicate custom-field targets do not write either value and block workflow", async () => {
  arm();
  const shared = "abc123XYZ78901";
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(
    makeCtx({
      idMap: { sa360_lead_uid: shared, sa360_lifecycle_stage: shared },
    }),
    "idem_collision",
    deps,
    { emitLifecycle: async () => {} }
  );
  assert.equal(calls.some((call) => call.body && "customFields" in call.body), false);
  assert.equal(calls.some((call) => call.url.includes("/workflow/")), false);
  assert.equal(
    calls.some((call) => Array.isArray(call.body?.tags) && (call.body.tags as string[]).includes(WORKFLOW_TRIGGER_TAG)),
    false
  );
  assert.equal(result.runStatus, "failed");
  assert.equal(result.workflowResult, "blocked");
  assert.equal(result.contactResult, "upserted");
  assert.equal(posted(calls, AUTOMATION_ENTRY_EVENT_TAG), false);
  assert.equal(posted(calls, "SA360::NICHE::VET"), true);
});

test("a completed contact is not upserted again", async () => {
  arm();
  const prior: VetOperationReceipt = {
    operation: "contact",
    idempotencyKey: "idem_replay:contact",
    outcome: "completed",
    externalId: "contact_kept",
    httpStatus: 200,
  };
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(makeCtx(), "idem_replay", deps, {
    emitLifecycle: async () => {},
    priorReceipts: [prior],
  });
  assert.equal(calls.some((call) => call.url.includes("/contacts/upsert")), false);
  assert.equal(result.contactIdGhl, "contact_kept");
  assert.equal(result.contactResult, "replayed");
});

test("an ambiguous contact outcome is not repeated", async () => {
  arm();
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(makeCtx(), "idem_hold", deps, {
    emitLifecycle: async () => {},
    priorReceipts: [
      {
        operation: "contact",
        idempotencyKey: "idem_hold:contact",
        outcome: "ambiguous",
        externalId: null,
        httpStatus: 0,
      },
    ],
  });
  assert.equal(calls.length, 0);
  assert.equal(result.contactResult, "ambiguous");
  assert.equal(result.workflowResult, "not_enrolled");
  assert.equal(result.runStatus, "failed");
});

test("a note failure stays separate and is not transport-retried", async () => {
  arm();
  const { deps, calls } = depsFrom((call) => {
    if (call.url.includes("/notes")) return new Response("upstream", { status: 500 });
    return okHandler(call);
  });
  const result = await executeLiveCanaryGhlSteps(makeCtx({ notes: true }), "idem_note", deps, {
    emitLifecycle: async () => {},
  });
  assert.equal(calls.filter((call) => call.url.includes("/notes")).length, 1);
  assert.equal(result.contactResult, "upserted");
  assert.equal(result.noteResult, "ambiguous");
  assert.equal(result.workflowResult, "enrolled");
  assert.equal(result.runStatus, "partial_success");
  const note = calls.find((call) => call.url.includes("/notes"));
  assert.equal(note?.body?.title, "SA360 lead");
  assert.equal(typeof note?.body?.body, "string");
});

function requiredFieldContext(workflowTriggerMode: "tag_trigger" | "direct_api"): GhlAdapterPlanContext {
  const ctx = makeCtx({
    workflowTriggerMode,
    enrichment: {
      sourceAttributes: { primary_reason: " " },
      enrichmentStatus: "partial",
      automationReadiness: "ready",
      unmappedSourceFieldKeys: [],
      sourceAttributeFieldMap: {
        primary_reason: { ghlFieldKey: "fieldReason01", requirement: "delivery_required" },
      },
      sourceEnrichmentPolicy: { intakeSummaryNotesEnabled: false },
    },
  });
  ctx.destinationFieldMapping = {
    ...ctx.destinationFieldMapping!,
    discoveredCustomFields: [
      {
        id: "fieldReason01",
        name: "Primary Reason",
        key: "primary_reason",
        fieldKey: "contact.primary_reason",
        dataType: "TEXT",
      },
    ],
  };
  return ctx;
}

test("unresolved delivery_required withholds the event tag for both enrollment modes", async () => {
  arm();
  for (const workflowTriggerMode of ["tag_trigger", "direct_api"] as const) {
    const { deps, calls } = depsFrom(okHandler);
    const result = await executeLiveCanaryGhlSteps(
      requiredFieldContext(workflowTriggerMode),
      `idem_required_${workflowTriggerMode}`,
      deps,
      { emitLifecycle: async () => {} }
    );
    assert.equal(posted(calls, AUTOMATION_ENTRY_EVENT_TAG), false, workflowTriggerMode);
    assert.equal(posted(calls, WORKFLOW_TRIGGER_TAG), false, workflowTriggerMode);
    assert.equal(posted(calls, "SA360::TRIGGER::AI_READY"), false, workflowTriggerMode);
    assert.equal(calls.some((call) => call.url.includes("/workflow/")), false, workflowTriggerMode);
    assert.equal(posted(calls, "SA360::NICHE::VET"), true, workflowTriggerMode);
    assert.equal(result.workflowResult, "blocked", workflowTriggerMode);
    assert.equal(result.contactResult, "upserted", workflowTriggerMode);
    assert.equal(result.runStatus, "partial_success", workflowTriggerMode);
    assert.equal(
      deliveryRetryDisposition({ status: result.runStatus, stepRuns: result.stepOutcomes }),
      "hold",
      workflowTriggerMode
    );
  }
});

test("duplicate targets withhold the event tag on direct API enrollment", async () => {
  arm();
  const shared = "abc123XYZ78901";
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(
    makeCtx({
      workflowTriggerMode: "direct_api",
      idMap: { sa360_lead_uid: shared, sa360_lifecycle_stage: shared },
    }),
    "idem_collision_direct",
    deps,
    { emitLifecycle: async () => {} }
  );
  assert.equal(posted(calls, AUTOMATION_ENTRY_EVENT_TAG), false);
  assert.equal(posted(calls, WORKFLOW_TRIGGER_TAG), false);
  assert.equal(calls.some((call) => call.url.includes("/workflow/")), false);
  assert.equal(posted(calls, "SA360::CLIENT::client_dest"), true);
  assert.equal(result.workflowResult, "blocked");
});

test("a resumed run posts a withheld event tag only after the required-write gate opens", async () => {
  arm();
  const priorTags: VetOperationReceipt = {
    operation: "tags",
    idempotencyKey: "idem_resume:tags",
    outcome: "completed",
    externalId: null,
    httpStatus: 200,
    withheldAutomationEntryTags: [AUTOMATION_ENTRY_EVENT_TAG],
  };
  const priorContact: VetOperationReceipt = {
    operation: "contact",
    idempotencyKey: "idem_resume:contact",
    outcome: "completed",
    externalId: "contact_kept",
    httpStatus: 200,
  };
  const { deps, calls } = depsFrom(okHandler);
  const opened = await executeLiveCanaryGhlSteps(makeCtx({ workflowTriggerMode: "direct_api" }), "idem_resume", deps, {
    emitLifecycle: async () => {},
    priorReceipts: [priorContact, priorTags],
  });
  assert.equal(calls.some((call) => call.url.includes("/contacts/upsert")), false);
  assert.deepEqual(
    tagLists(calls).filter((tags) => tags.includes(AUTOMATION_ENTRY_EVENT_TAG)),
    [[AUTOMATION_ENTRY_EVENT_TAG]]
  );
  assert.equal(posted(calls, "SA360::NICHE::VET"), false);
  assert.equal(calls.some((call) => call.url.includes("/workflow/")), true);
  assert.equal(opened.workflowResult, "enrolled");

  const stillBlocked = depsFrom(okHandler);
  const shared = "abc123XYZ78901";
  const held = await executeLiveCanaryGhlSteps(
    makeCtx({ idMap: { sa360_lead_uid: shared, sa360_lifecycle_stage: shared } }),
    "idem_resume_held",
    stillBlocked.deps,
    { emitLifecycle: async () => {}, priorReceipts: [priorContact, priorTags] }
  );
  assert.equal(posted(stillBlocked.calls, AUTOMATION_ENTRY_EVENT_TAG), false);
  assert.equal(posted(stillBlocked.calls, WORKFLOW_TRIGGER_TAG), false);
  assert.equal(held.workflowResult, "blocked");
});

test("ambiguous and rejected tag receipts do not backfill a withheld event tag", async () => {
  arm();
  const contact: VetOperationReceipt = {
    operation: "contact",
    idempotencyKey: "idem_tag_hold:contact",
    outcome: "completed",
    externalId: "contact_kept",
    httpStatus: 200,
  };
  for (const outcome of ["ambiguous", "rejected"] as const) {
    const { deps, calls } = depsFrom(okHandler);
    const result = await executeLiveCanaryGhlSteps(makeCtx({ workflowTriggerMode: "direct_api" }), `idem_${outcome}`, deps, {
      emitLifecycle: async () => {},
      priorReceipts: [
        contact,
        {
          operation: "tags",
          idempotencyKey: `idem_${outcome}:tags`,
          outcome,
          externalId: null,
          httpStatus: outcome === "ambiguous" ? 500 : 422,
          withheldAutomationEntryTags: [AUTOMATION_ENTRY_EVENT_TAG],
        },
      ],
    });
    assert.equal(posted(calls, AUTOMATION_ENTRY_EVENT_TAG), false, outcome);
    assert.equal(calls.some((call) => call.url.includes("/tags")), false, outcome);
    assert.equal(result.runStatus, "failed", outcome);
  }
});

test("mode none still posts the event tag only when the required-write gate is open", async () => {
  arm();
  const open = depsFrom(okHandler);
  const opened = await executeLiveCanaryGhlSteps(makeCtx({ workflowTriggerMode: "none" }), "idem_none_open", open.deps, {
    emitLifecycle: async () => {},
  });
  assert.equal(posted(open.calls, AUTOMATION_ENTRY_EVENT_TAG), true);
  assert.equal(open.calls.some((call) => call.url.includes("/workflow/")), false);
  assert.equal(opened.workflowResult, "skipped");

  const required = requiredFieldContext("tag_trigger");
  const noneClosed = makeCtx({ workflowTriggerMode: "none" });
  noneClosed.sourceEnrichment = required.sourceEnrichment;
  noneClosed.destinationFieldMapping = {
    ...required.destinationFieldMapping!,
    workflowTriggerMode: "none",
  };
  const closedRun = depsFrom(okHandler);
  const held = await executeLiveCanaryGhlSteps(noneClosed, "idem_none_closed", closedRun.deps, {
    emitLifecycle: async () => {},
  });
  assert.equal(posted(closedRun.calls, AUTOMATION_ENTRY_EVENT_TAG), false);
  assert.equal(closedRun.calls.some((call) => call.url.includes("/workflow/")), false);
  assert.equal(held.workflowResult, "skipped");
});

test("the simulation gate matches a known unresolved delivery_required block", () => {
  const blocked = requiredFieldContext("direct_api");
  assert.equal(knownWritePlanBlocksAutomationEntry(blocked), true);
  const preview = planRoutingTagPreview({
    locationId: blocked.plan.destinationSubaccountIdGhl,
    tags: buildTagRequest(blocked).tags,
    blockAutomationEntry: knownWritePlanBlocksAutomationEntry(blocked),
  });
  assert.equal(preview.automationEntry.disposition, "withheld");
  assert.equal(preview.tags.includes(AUTOMATION_ENTRY_EVENT_TAG), false);
  assert.equal(preview.automationEntry.includedInThisPreviewPost, false);
  const shared = "abc123XYZ78901";
  const collided = makeCtx({ idMap: { sa360_lead_uid: shared, sa360_lifecycle_stage: shared } });
  assert.equal(knownWritePlanBlocksAutomationEntry(collided), true);
  assert.equal(knownWritePlanBlocksAutomationEntry(makeCtx()), false);
});

test("an opportunity failure can already have posted the event tag", async () => {
  arm();
  const { deps, calls } = depsFrom((call) => {
    if (call.url.includes("/opportunities")) return new Response("upstream", { status: 500 });
    return okHandler(call);
  });
  const result = await executeLiveCanaryGhlSteps(makeCtx({ workflowTriggerMode: "direct_api" }), "idem_opp_fail", deps, {
    emitLifecycle: async () => {},
  });
  const tagAt = calls.findIndex((call) => posted([call], AUTOMATION_ENTRY_EVENT_TAG));
  const oppAt = calls.findIndex((call) => call.url.includes("/opportunities"));
  assert.equal(tagAt >= 0 && oppAt > tagAt, true);
  assert.equal(calls.some((call) => call.url.includes("/workflow/")), false);
  assert.equal(result.workflowResult, "skipped");
  assert.equal(result.runStatus, "failed");
});

test("a delivered intake note is readable and is not posted again on retry", async () => {
  arm();
  const ctx = makeCtx({
    notes: true,
    enrichment: {
      sourceAttributes: {
        date_of_birth: "1968-02-20",
        sex: "Male",
        marital_status: "Married",
        primary_reason: "Cover Funeral & Burial Expenses",
        ip_address: "203.0.113.10",
        phone_verified: true,
        fbclid: "IwAR123",
      },
      enrichmentStatus: "partial",
      automationReadiness: "ready",
      unmappedSourceFieldKeys: ["anura_result", "session_recording_url"],
      sourceAttributeFieldMap: {},
      sourceEnrichmentPolicy: { intakeSummaryNotesEnabled: true },
      normalizedPayload: {
        contact: { state: "Alabama" },
        routing: {
          source_intake: {
            sourceAttributes: { date_of_birth: "1968-02-20", sex: "Male" },
          },
        },
      },
      receivedAt: "2026-11-18T18:04:00.000Z",
    },
  });
  ctx.plan = {
    ...ctx.plan,
    sourcePhoneE164: "+19193003939",
    sourceEmail: "stevetest@gmail.com",
    steps: [
      {
        id: "step_names",
        deliveryPlanId: "plan_vet",
        stepOrder: 0,
        stepType: "normalize_lead",
        status: "planned",
        title: "Names",
        description: null,
        targetSystem: "ghl",
        targetId: null,
        requestPreviewJson: { firstName: "Steve", lastName: "Test" },
        resultPreviewJson: null,
        warnings: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
  };
  const first = depsFrom(okHandler);
  const delivered = await executeLiveCanaryGhlSteps(ctx, "idem_steve_note", first.deps, {
    emitLifecycle: async () => {},
  });
  const notes = first.calls.filter((call) => call.url.includes("/notes"));
  assert.equal(notes.length, 1);
  assert.equal(notes[0]?.body?.title, "SA360 lead");
  const noteBody = String(notes[0]?.body?.body ?? "");
  assert.match(noteBody, /^KEY INFO:/);
  assert.match(noteBody, /Lead: Steve Test/);
  assert.match(noteBody, /Phone: \+19193003939/);
  assert.match(noteBody, /Email: stevetest@gmail.com/);
  assert.match(noteBody, /State: Alabama/);
  assert.match(noteBody, /DOB: 02\/20\/1968/);
  assert.match(noteBody, /Sex: Male/);
  assert.match(noteBody, /Marital Status: Married/);
  assert.match(noteBody, /Primary Reason: Cover Funeral & Burial Expenses/);
  assert.equal(noteBody.includes("SA360 event"), false);
  assert.equal(noteBody.includes("not supplied"), false);
  assert.equal(noteBody.includes("203.0.113.10"), false);
  assert.equal(noteBody.includes("IwAR123"), false);
  assert.equal(noteBody.includes("phone_verified"), false);
  assert.equal(noteBody.includes("anura_result"), false);
  const upsert = first.calls.find((call) => call.url.includes("/contacts/upsert"));
  assert.equal(upsert?.body?.dateOfBirth, "1968-02-20");
  assert.equal(delivered.noteResult, "persisted");
  assert.equal(delivered.contactResult, "upserted");

  const retry = depsFrom(okHandler);
  const replayed = await executeLiveCanaryGhlSteps(ctx, "idem_steve_note", retry.deps, {
    emitLifecycle: async () => {},
    priorReceipts: [
      {
        operation: "note",
        idempotencyKey: "idem_steve_note:note:1",
        outcome: "completed",
        externalId: "note_1",
        httpStatus: 201,
      },
    ],
  });
  assert.equal(retry.calls.some((call) => call.url.includes("/notes")), false);
  assert.equal(replayed.noteResult, "persisted");
});

/**
 * Recovery idempotency for the two operations that previously had no
 * completed-receipt guard. These assert on the recorded HTTP calls, because
 * the risk is a real second write to GoHighLevel, not a wrong status.
 */

const COMPLETED_CONTACT: VetOperationReceipt = {
  operation: "contact",
  idempotencyKey: "idem_recovery:contact",
  outcome: "completed",
  externalId: "contact_kept",
  httpStatus: 200,
};

function opportunityCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.url.includes("/opportunities"));
}

function ownerCalls(calls: Call[]): Call[] {
  return calls.filter(
    (call) => call.method === "PUT" && call.url.includes("/contacts/") && call.body !== null && "assignedTo" in call.body
  );
}

test("a completed opportunity is not created a second time on resume", async () => {
  arm();
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(makeCtx(), "idem_recovery", deps, {
    emitLifecycle: async () => {},
    priorReceipts: [
      COMPLETED_CONTACT,
      {
        operation: "opportunity",
        idempotencyKey: "idem_recovery:opportunity",
        outcome: "completed",
        externalId: "opp_existing",
        httpStatus: 200,
      },
    ],
  });
  assert.deepEqual(opportunityCalls(calls), []);
  assert.equal(result.opportunityIdGhl, "opp_existing");
  const step = result.stepOutcomes.find((entry) => entry.stepType === "create_or_update_opportunity");
  assert.equal(step?.status, "succeeded");
  assert.equal(step?.externalId, "opp_existing");
  assert.equal(step?.externalCallExecuted, false);
});

test("an opportunity with an unknown outcome is not created again and fails the run", async () => {
  arm();
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(makeCtx(), "idem_recovery_amb", deps, {
    emitLifecycle: async () => {},
    priorReceipts: [
      COMPLETED_CONTACT,
      {
        operation: "opportunity",
        idempotencyKey: "idem_recovery_amb:opportunity",
        outcome: "ambiguous",
        externalId: null,
        httpStatus: null,
      },
    ],
  });
  assert.deepEqual(opportunityCalls(calls), []);
  assert.equal(result.runStatus, "failed");
  const step = result.stepOutcomes.find((entry) => entry.stepType === "create_or_update_opportunity");
  assert.equal(step?.status, "failed");
  assert.equal(step?.errorCode, "hold_ambiguous");
  assert.equal(step?.externalCallExecuted, false);
});

test("a completed owner assignment is not written over on resume", async () => {
  arm();
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(makeCtx(), "idem_recovery_owner", deps, {
    emitLifecycle: async () => {},
    priorReceipts: [
      COMPLETED_CONTACT,
      {
        operation: "owner",
        idempotencyKey: "idem_recovery_owner:owner",
        outcome: "completed",
        externalId: "contact_kept",
        httpStatus: 200,
      },
    ],
  });
  // Whoever owns this contact now keeps it: the destination default is not
  // re-asserted over a human reassignment made since the first attempt.
  assert.deepEqual(ownerCalls(calls), []);
  const step = result.stepOutcomes.find((entry) => entry.stepType === "assign_owner");
  assert.equal(step?.status, "succeeded");
  assert.equal(step?.externalCallExecuted, false);
});

test("a first attempt still creates the opportunity and assigns the owner", async () => {
  // The guards must only suppress a repeat. With no prior receipts both
  // operations run exactly once.
  arm();
  const { deps, calls } = depsFrom(okHandler);
  const result = await executeLiveCanaryGhlSteps(makeCtx(), "idem_recovery_first", deps, {
    emitLifecycle: async () => {},
  });
  assert.equal(opportunityCalls(calls).length, 1);
  assert.equal(ownerCalls(calls).length, 1);
  assert.equal(result.opportunityIdGhl, "opp_1");
});
