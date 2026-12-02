/**
 * Receipt round trip for unattended recovery.
 *
 * The executor tests inject `priorReceipts` directly, which proves the guards
 * fire but never proves a receipt survives the trip to storage and back. These
 * tests take the step rows a real run produced, put them through the exact
 * projection each unattended loader applies, rebuild the receipts the way
 * recovery does, and run a second attempt from those. Nothing is injected.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

import type { GhlAdapterPlanContext } from "./ghl-delivery-adapter.types.js";
import type { GhlLiveHttpDeps } from "./ghl-live-transport.js";
import { executeLiveCanaryGhlSteps, type LiveCanaryStepOutcome } from "./ghl-live-canary-executor.service.js";
import {
  deliveryRetryDisposition,
  receiptFromPersistedStep,
  retryDecision,
  type VetOperationReceipt,
} from "./vet-ghl-delivery-contract.js";
import {
  enableLiveCanaryRuntimeForTests,
  resetDeliveryRuntimeTestState,
} from "../../test/delivery-runtime-mode-test-helpers.js";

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
      calls.push({
        method: init?.method ?? "GET",
        url: String(input),
        body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      });
      return handler(calls[calls.length - 1] as Call);
    },
  };
  return { deps, calls };
}

function ctx(): GhlAdapterPlanContext {
  return {
    plan: {
      id: "plan_rt",
      routingDryRunDecisionId: "dec_rt",
      masterClientAccountId: "master_1",
      sourceLeadUid: "lead_rt",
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
      id: "rule_rt",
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
      sa360CustomFieldIdMapJson: {},
      customFieldStampRequired: false,
      ownerAssignmentRequired: false,
      workflowStartRequired: true,
      workflowTriggerMode: "direct_api",
      intakeSummaryNotesEnabled: false,
    },
    sourceEnrichment: undefined,
  };
}

/**
 * The projection `findRun` in `association-ongoing-delivery.ts` and
 * `findRunForDecision` in `ghl-association-dispatch.ts` both apply. Anything
 * these two drop is gone before recovery ever sees it.
 */
function throughUnattendedLoader(steps: LiveCanaryStepOutcome[]) {
  return steps.map((step) => ({
    stepType: step.stepType,
    status: step.status,
    externalId: step.externalId,
    errorCode: step.errorCode,
    responseRedactedJson: step.responseRedactedJson,
  }));
}

function recoveredReceipts(steps: LiveCanaryStepOutcome[]): VetOperationReceipt[] {
  return throughUnattendedLoader(steps)
    .map((step) => receiptFromPersistedStep(step))
    .filter((receipt): receipt is VetOperationReceipt => receipt !== null);
}

function receiptFor(receipts: VetOperationReceipt[], operation: string) {
  return receipts.find((receipt) => receipt.operation === operation) ?? null;
}

/** Contact and opportunity succeed; the required workflow is refused. */
function workflowRefusedHandler(call: Call): Response {
  if (call.url.includes("/contacts/upsert")) {
    return new Response(JSON.stringify({ contact: { id: "contact_rt" } }), { status: 200 });
  }
  if (call.url.includes("/opportunities")) {
    return new Response(JSON.stringify({ opportunity: { id: "opp_rt" } }), { status: 200 });
  }
  if (call.url.includes("/workflow/")) {
    return new Response(JSON.stringify({ message: "workflow not published" }), { status: 422 });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}

function opportunityCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.url.includes("/opportunities"));
}

function ownerCalls(calls: Call[]): Call[] {
  return calls.filter(
    (call) =>
      call.method === "PUT" && call.url.includes("/contacts/") && call.body !== null && "assignedTo" in call.body
  );
}

test("a live opportunity write stores a receipt that survives the unattended loader", async () => {
  arm();
  const { deps } = depsFrom(workflowRefusedHandler);
  const first = await executeLiveCanaryGhlSteps(ctx(), "idem_rt_persist", deps, {
    emitLifecycle: async () => {},
  });

  const receipts = recoveredReceipts(first.stepOutcomes);
  const opportunity = receiptFor(receipts, "opportunity");
  assert.equal(opportunity?.outcome, "completed");
  // The id is the whole point: without it a recovery cannot reuse the
  // opportunity and has to create another one.
  assert.equal(opportunity?.externalId, "opp_rt");
  assert.equal(retryDecision(opportunity), "skip_completed");

  const owner = receiptFor(receipts, "owner");
  assert.equal(owner?.outcome, "completed");
  assert.equal(retryDecision(owner), "skip_completed");

  // No step is mistaken for an ambiguous contact any more.
  assert.equal(receiptFor(receipts, "contact")?.outcome, "completed");
  assert.equal(receiptFor(receipts, "contact")?.externalId, "contact_rt");
});

test("unattended recovery reuses the opportunity and leaves the owner alone", async () => {
  // The original incident shape: contact, opportunity and owner all land, and
  // the required workflow never leaves the gate because no workflow id is
  // configured. An operator fixes the config and the lead is replayed.
  arm();
  const unconfigured = ctx();
  (unconfigured.rule as { destinationWorkflowIdGhl: string | null }).destinationWorkflowIdGhl = null;

  const firstRun = depsFrom(workflowRefusedHandler);
  const first = await executeLiveCanaryGhlSteps(unconfigured, "idem_rt_resume", firstRun.deps, {
    emitLifecycle: async () => {},
  });
  assert.equal(first.runStatus, "failed");
  assert.equal(opportunityCalls(firstRun.calls).length, 1);
  assert.equal(ownerCalls(firstRun.calls).length, 1);
  assert.equal(firstRun.calls.some((call) => call.url.includes("/workflow/")), false);

  // The run is open and every executed operation completed, so the dispatcher
  // is allowed to resume it rather than hold it.
  assert.equal(
    deliveryRetryDisposition({ status: first.runStatus, stepRuns: throughUnattendedLoader(first.stepOutcomes) }),
    "resume"
  );

  const secondRun = depsFrom(workflowRefusedHandler);
  const second = await executeLiveCanaryGhlSteps(ctx(), "idem_rt_resume", secondRun.deps, {
    emitLifecycle: async () => {},
    priorReceipts: recoveredReceipts(first.stepOutcomes),
  });

  assert.deepEqual(opportunityCalls(secondRun.calls), []);
  assert.deepEqual(ownerCalls(secondRun.calls), []);
  assert.equal(second.opportunityIdGhl, "opp_rt");
  // The completed contact is preserved and not upserted again.
  assert.equal(secondRun.calls.some((call) => call.url.includes("/contacts/upsert")), false);
  assert.equal(second.contactIdGhl, "contact_rt");
  // Only the operation that never completed is attempted again.
  assert.equal(secondRun.calls.some((call) => call.url.includes("/workflow/")), true);
  // And it is still refused, so the required failure stays visible.
  assert.equal(second.runStatus, "failed");
});

test("a completed workflow is preserved across the round trip", async () => {
  arm();
  const okThenFail = (call: Call): Response => {
    if (call.url.includes("/contacts/upsert")) {
      return new Response(JSON.stringify({ contact: { id: "contact_rt" } }), { status: 200 });
    }
    if (call.url.includes("/opportunities")) {
      return new Response(JSON.stringify({ opportunity: { id: "opp_rt" } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const { deps } = depsFrom(okThenFail);
  const first = await executeLiveCanaryGhlSteps(ctx(), "idem_rt_wf", deps, { emitLifecycle: async () => {} });

  const workflow = receiptFor(recoveredReceipts(first.stepOutcomes), "workflow");
  assert.equal(workflow?.outcome, "completed");
  assert.equal(retryDecision(workflow), "skip_completed");
});

test("an uncertain opportunity outcome stays uncertain through the round trip", async () => {
  arm();
  const transportFail = (call: Call): Response => {
    if (call.url.includes("/contacts/upsert")) {
      return new Response(JSON.stringify({ contact: { id: "contact_rt" } }), { status: 200 });
    }
    if (call.url.includes("/opportunities")) {
      // A 5xx may or may not have created the opportunity.
      return new Response(JSON.stringify({ message: "upstream error" }), { status: 502 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const { deps } = depsFrom(transportFail);
  const first = await executeLiveCanaryGhlSteps(ctx(), "idem_rt_unknown", deps, {
    emitLifecycle: async () => {},
  });

  const opportunity = receiptFor(recoveredReceipts(first.stepOutcomes), "opportunity");
  assert.equal(opportunity?.outcome, "ambiguous");
  assert.equal(retryDecision(opportunity), "hold_ambiguous");

  // The run must not be retryable: a retry could duplicate the opportunity.
  assert.equal(
    deliveryRetryDisposition({ status: first.runStatus, stepRuns: throughUnattendedLoader(first.stepOutcomes) }),
    "hold"
  );
});

test("a held opportunity records its own receipt, so a third attempt still holds", async () => {
  arm();
  const { deps, calls } = depsFrom(workflowRefusedHandler);
  const held = await executeLiveCanaryGhlSteps(ctx(), "idem_rt_rehold", deps, {
    emitLifecycle: async () => {},
    priorReceipts: [
      {
        operation: "contact",
        idempotencyKey: "idem_rt_rehold:contact",
        outcome: "completed",
        externalId: "contact_rt",
        httpStatus: 200,
      },
      {
        operation: "opportunity",
        idempotencyKey: "idem_rt_rehold:opportunity",
        outcome: "ambiguous",
        externalId: null,
        httpStatus: null,
      },
    ],
  });
  assert.deepEqual(opportunityCalls(calls), []);

  // Without a receipt on the hold step the next read would call it
  // failed_before_send and let a third attempt create the opportunity.
  const opportunity = receiptFor(recoveredReceipts(held.stepOutcomes), "opportunity");
  assert.equal(opportunity?.outcome, "ambiguous");
  assert.equal(retryDecision(opportunity), "hold_ambiguous");
  assert.equal(
    deliveryRetryDisposition({ status: held.runStatus, stepRuns: throughUnattendedLoader(held.stepOutcomes) }),
    "hold"
  );
});

test("a held owner assignment records its own receipt", async () => {
  arm();
  const { deps, calls } = depsFrom(workflowRefusedHandler);
  const held = await executeLiveCanaryGhlSteps(ctx(), "idem_rt_owner_hold", deps, {
    emitLifecycle: async () => {},
    priorReceipts: [
      {
        operation: "contact",
        idempotencyKey: "idem_rt_owner_hold:contact",
        outcome: "completed",
        externalId: "contact_rt",
        httpStatus: 200,
      },
      {
        operation: "owner",
        idempotencyKey: "idem_rt_owner_hold:owner",
        outcome: "rejected",
        externalId: "contact_rt",
        httpStatus: 422,
      },
    ],
  });
  assert.deepEqual(ownerCalls(calls), []);

  const owner = receiptFor(recoveredReceipts(held.stepOutcomes), "owner");
  assert.equal(owner?.outcome, "rejected");
  assert.equal(retryDecision(owner), "hold_rejected");
});

test("a persisted receipt survives even a loader that drops stepType", async () => {
  // Defence in depth for the two fixes that have to agree. The loaders now
  // carry stepType, but a stored receipt resolves its own operation without
  // it, so narrowing a projection again cannot silently turn a completed
  // external write back into an ambiguous contact.
  arm();
  const { deps } = depsFrom(workflowRefusedHandler);
  const first = await executeLiveCanaryGhlSteps(ctx(), "idem_rt_depth", deps, {
    emitLifecycle: async () => {},
  });

  const narrowed = first.stepOutcomes.map((step) => ({
    errorCode: step.errorCode,
    responseRedactedJson: step.responseRedactedJson,
  }));
  const receipts = narrowed
    .map((step) => receiptFromPersistedStep(step))
    .filter((receipt): receipt is VetOperationReceipt => receipt !== null);

  const opportunity = receiptFor(receipts, "opportunity");
  assert.equal(opportunity?.outcome, "completed");
  assert.equal(opportunity?.externalId, "opp_rt");
  assert.equal(retryDecision(opportunity), "skip_completed");
  assert.equal(receiptFor(receipts, "owner")?.outcome, "completed");
  assert.equal(receiptFor(receipts, "owner")?.externalId, "contact_rt");
  // Neither of the two operations this correction covers is misfiled under
  // contact any more. Steps that store no receipt of their own still need
  // stepType, which is why both fixes are in.
  const contactReceipts = receipts.filter((receipt) => receipt.operation === "contact");
  assert.equal(
    contactReceipts.some((receipt) => receipt.externalId === "opp_rt"),
    false
  );
  assert.equal(receiptFor(receipts, "contact")?.outcome, "completed");
});

/**
 * The two unattended loaders are private closures, so the round-trip tests
 * above mirror their projection rather than calling them. These guards pin the
 * real source so the mirror cannot drift from it: narrowing either projection
 * again is what caused the defect in the first place.
 */
const RECOVERY_PROJECTION_FIELDS = ["stepType", "status", "externalId", "errorCode", "responseRedactedJson"];

function sliceAfter(source: string, marker: string): string {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `marker not found: ${marker}`);
  return source.slice(start, start + 1200);
}

test("the association loader keeps every field recovery resolves a step from", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../association-ongoing-delivery.ts"),
    "utf8"
  );
  const loader = sliceAfter(source, "findRun: async (planId)");
  for (const field of RECOVERY_PROJECTION_FIELDS) {
    assert.ok(loader.includes(`${field}: step.${field}`), `association loader drops ${field}`);
  }
});

test("the dispatch loader selects and keeps every field recovery resolves a step from", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../ghl-association-dispatch/ghl-association-dispatch.ts"),
    "utf8"
  );
  const select = sliceAfter(source, "async function findRunForDecision");
  for (const field of RECOVERY_PROJECTION_FIELDS) {
    // Present in the Prisma select and carried through the mapping.
    assert.ok(select.includes(`${field}: true`), `dispatch loader does not select ${field}`);
    assert.ok(select.includes(`${field}: step.${field}`), `dispatch loader drops ${field}`);
  }
});
