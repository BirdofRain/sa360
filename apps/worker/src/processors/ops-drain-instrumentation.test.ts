import assert from "node:assert/strict";
import test from "node:test";
import type { Job } from "bullmq";

import { COMPANY_SHEETS_DISPATCH_JOB, GHL_ASSOCIATION_DISPATCH_JOB, type OpsDrainId } from "@sa360/shared";

import { CompanySheetsDrainTimeoutError } from "../lib/company-sheets-drain-http.js";
import type { DrainAttemptResult, OpsRecorder } from "../lib/ops-instrumentation.js";
import { processCompanySheetsDispatchJob } from "./company-sheets-dispatch.processor.js";
import { processGhlAssociationDispatchJob } from "./ghl-association-dispatch.processor.js";

type Event = { kind: "start" | "finish"; drain: OpsDrainId; result?: DrainAttemptResult };

function fakeOps() {
  const events: Event[] = [];
  const ops: OpsRecorder = {
    enabled: true,
    drainStarted: (drain) => void events.push({ kind: "start", drain }),
    drainFinished: (drain, result) => void events.push({ kind: "finish", drain, result }),
    jobStalled() {},
    startHeartbeat() {},
    stopHeartbeat() {},
    async flush() {},
  };
  return { ops, events };
}

const ghlJob = { id: "g1", name: GHL_ASSOCIATION_DISPATCH_JOB, data: {} } as unknown as Job;
const sheetsJob = { id: "s1", name: COMPANY_SHEETS_DISPATCH_JOB, data: {} } as unknown as Job;
const ghlEnv = { SA360_GHL_ONGOING_DELIVERY_ENABLED: "true", ADMIN_API_KEY: "synthetic-admin", SA360_API_INTERNAL_URL: "http://127.0.0.1:3001" };

async function withSheetsEnv(values: Record<string, string | undefined>, fn: () => Promise<void>) {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(values)) previous.set(key, process.env[key]);
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const sheetsEnv = { SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED: "true", ADMIN_API_KEY: "synthetic-admin", SA360_API_INTERNAL_URL: "http://127.0.0.1:3001" };

test("GHL drain: an ok drain with nothing to do is recorded with its aggregate counters only", async () => {
  const { ops, events } = fakeOps();
  const result = await processGhlAssociationDispatchJob(ghlJob, {
    env: ghlEnv,
    ops,
    postImpl: async () => ({
      status: 200,
      body: JSON.stringify({ ok: true, processed: 0, delivered: 0, settled: 0, uncertain: 0, contact: "someone@example.test" }),
    }),
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(events.map((e) => e.kind), ["start", "finish"]);
  const finish = events[1].result;
  assert.equal(finish?.outcome, "ok");
  assert.equal(finish?.httpStatus, 200);
  assert.deepEqual(finish?.counters, { processed: 0, executed: null, deferred: null, delivered: 0, settled: 0, uncertain: 0, stopReason: null });
  assert.equal(JSON.stringify(events).includes("someone@example.test"), false);
});

test("GHL drain: failures are recorded and the original errors still propagate", async () => {
  const http = fakeOps();
  await assert.rejects(
    processGhlAssociationDispatchJob(ghlJob, { env: ghlEnv, ops: http.ops, postImpl: async () => ({ status: 503, body: "" }) }),
    /ghl_association_dispatch_http_error/
  );
  assert.equal(http.events[1].result?.outcome, "http_error");
  assert.equal(http.events[1].result?.httpStatus, 503);
  assert.equal(http.events.length, 2);

  const timeout = fakeOps();
  await assert.rejects(
    processGhlAssociationDispatchJob(ghlJob, {
      env: ghlEnv,
      ops: timeout.ops,
      postImpl: async () => {
        throw new CompanySheetsDrainTimeoutError();
      },
    }),
    CompanySheetsDrainTimeoutError
  );
  assert.equal(timeout.events[1].result?.outcome, "timeout");

  const network = fakeOps();
  await assert.rejects(
    processGhlAssociationDispatchJob(ghlJob, {
      env: ghlEnv,
      ops: network.ops,
      postImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
    /ECONNREFUSED/
  );
  assert.equal(network.events[1].result?.outcome, "network_error");
});

test("GHL drain: skipped runs are recorded as skipped, never ok, and do not call the API", async () => {
  for (const [env, outcome, skipped] of [
    [{}, "skipped_disabled", "service_disabled"],
    [{ SA360_GHL_ONGOING_DELIVERY_ENABLED: "true" }, "skipped_credential_missing", "admin_key_missing"],
  ] as const) {
    const { ops, events } = fakeOps();
    let posts = 0;
    const result = await processGhlAssociationDispatchJob(ghlJob, {
      env,
      ops,
      postImpl: async () => {
        posts += 1;
        return { status: 200, body: "" };
      },
    });
    assert.equal(result.skipped, skipped);
    assert.equal(posts, 0);
    assert.equal(events[1].result?.outcome, outcome);
  }
});

test("GHL drain: with instrumentation off the processor behaves exactly as before and touches no recorder", async () => {
  let posts = 0;
  const result = await processGhlAssociationDispatchJob(ghlJob, {
    env: ghlEnv,
    postImpl: async () => {
      posts += 1;
      return { status: 200, body: "{}" };
    },
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(posts, 1);
});

test("Sheets drain: ok, http error, timeout, and malformed response are each recorded once", async () => {
  await withSheetsEnv(sheetsEnv, async () => {
    const ok = fakeOps();
    await processCompanySheetsDispatchJob(sheetsJob, {
      ops: ok.ops,
      postImpl: async () => ({ status: 200, body: JSON.stringify({ ok: true, processed: 3, executed: 2, deferred: 1, durationMs: 40, stopReason: "time_budget" }) }),
    });
    assert.equal(ok.events[1].result?.outcome, "ok");
    assert.equal(ok.events[1].result?.counters?.processed, 3);
    assert.equal(ok.events[1].result?.counters?.stopReason, "time_budget");

    const httpError = fakeOps();
    await assert.rejects(
      processCompanySheetsDispatchJob(sheetsJob, { ops: httpError.ops, postImpl: async () => ({ status: 500, body: "" }) }),
      /company_sheets_dispatch_http_error/
    );
    assert.equal(httpError.events[1].result?.outcome, "http_error");

    const malformed = fakeOps();
    await assert.rejects(
      processCompanySheetsDispatchJob(sheetsJob, { ops: malformed.ops, postImpl: async () => ({ status: 200, body: "<html>" }) }),
      /company_sheets_dispatch_malformed_response/
    );
    assert.equal(malformed.events[1].result?.outcome, "malformed_response");

    const timeout = fakeOps();
    await assert.rejects(
      processCompanySheetsDispatchJob(sheetsJob, {
        ops: timeout.ops,
        postImpl: async () => {
          throw new CompanySheetsDrainTimeoutError();
        },
      }),
      CompanySheetsDrainTimeoutError
    );
    assert.equal(timeout.events[1].result?.outcome, "timeout");
    for (const run of [ok, httpError, malformed, timeout]) assert.equal(run.events.length, 2);
  });
});

test("Sheets drain: flag off and missing credential are skips and never a success", async () => {
  await withSheetsEnv({ SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED: undefined }, async () => {
    const { ops, events } = fakeOps();
    const result = await processCompanySheetsDispatchJob(sheetsJob, { ops, postImpl: async () => assert.fail("must not post") });
    assert.equal(result.skipped, "dispatch_disabled");
    assert.equal(events[1].result?.outcome, "skipped_disabled");
  });
  await withSheetsEnv({ ...sheetsEnv, ADMIN_API_KEY: undefined }, async () => {
    const { ops, events } = fakeOps();
    const result = await processCompanySheetsDispatchJob(sheetsJob, { ops, postImpl: async () => assert.fail("must not post") });
    assert.equal(result.skipped, "admin_key_missing");
    assert.equal(events[1].result?.outcome, "skipped_credential_missing");
  });
});

test("the instrumentation never carries credentials, URLs or response bodies", async () => {
  const { ops, events } = fakeOps();
  await processGhlAssociationDispatchJob(ghlJob, {
    env: ghlEnv,
    ops,
    postImpl: async () => ({ status: 200, body: JSON.stringify({ processed: 1, token: "secret-token-value" }) }),
  });
  const text = JSON.stringify(events);
  for (const forbidden of ["synthetic-admin", "127.0.0.1", "secret-token-value", "x-sa360-admin-key"]) {
    assert.equal(text.includes(forbidden), false, forbidden);
  }
});
