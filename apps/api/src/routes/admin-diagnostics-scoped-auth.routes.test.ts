import assert from "node:assert/strict";
import diagnosticsChannel from "node:diagnostics_channel";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";
import Fastify, { type FastifyInstance } from "fastify";

import { ADMIN_KEY_HEADER, verifyAdminApiKey } from "../lib/admin-auth.js";
import {
  DIAGNOSTICS_KEY_ENV,
  DIAGNOSTICS_KEY_HEADER,
  DIAGNOSTICS_ROUTE_ALLOWLIST,
  registerDiagnosticsCredentialGate,
} from "../lib/diagnostics-auth.js";
import { buildGhlRunDiagnostic } from "../services/delivery-diagnostics/ghl-run-diagnostic.js";
import { createFixedWindowRateLimiter } from "../services/delivery-diagnostics/limits.js";
import {
  FIXTURE_LOCATION,
  FIXTURE_PII,
  contactStep,
  destinationFixture,
  opportunityFailed,
  outboxFixture,
  ownerFailed,
  runFixture,
  sourceLeadFixture,
  tagStep,
  workflowSkipped,
} from "../test/delivery-diagnostics-fixtures.js";
import { adminDeliveryDiagnosticsRoutes, type AdminDeliveryDiagnosticsRouteOptions } from "./admin-delivery-diagnostics.js";

const SCOPED_KEY = "synthetic-scoped-read-key-0001-abcdef";
const ADMIN_KEY = "synthetic-admin-key-for-route-tests-1";
const BASE = "/admin/v1/delivery-diagnostics";

const ENV_NAMES = [DIAGNOSTICS_KEY_ENV, "ADMIN_API_KEY", "SA360_ADMIN_KEY", "SA360_ADMIN_API_KEY", "SA360_AUDIT_READONLY_KEY"];
const saved: Record<string, string | undefined> = {};

before(() => {
  for (const name of ENV_NAMES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  process.env[DIAGNOSTICS_KEY_ENV] = SCOPED_KEY;
});

after(() => {
  for (const name of ENV_NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

const readOnlyTxStub = {
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({ $executeRaw: async () => 0 }),
} as unknown as PrismaClient;
const dbThatMustNotBeUsed = readOnlyTxStub;

const stubSummary = (async (_deps: unknown, query: { window: string }) => ({
  generatedAt: "2026-12-08T12:00:00.000Z",
  window: { key: query.window },
  readOnly: true,
  attention: [],
})) as unknown as NonNullable<AdminDeliveryDiagnosticsRouteOptions["loadSummary"]>;

function partialSuccessDiagnostic() {
  const run = runFixture({
    status: "partial_success",
    summary: `partial for ${FIXTURE_PII}`,
    errors: [`contact ${FIXTURE_PII} rejected`],
    warnings: ["owner step failed"],
    stepRuns: [contactStep(), tagStep(), workflowSkipped(), opportunityFailed(), ownerFailed()],
  });
  return buildGhlRunDiagnostic({
    run,
    destination: destinationFixture(),
    accountStatus: "active",
    outbox: outboxFixture({ liveRunId: run.id }),
    sourceLead: sourceLeadFixture,
    onboardingTestAttemptKeys: [],
    onboardingTestAttemptId: null,
  });
}

async function build(extra: AdminDeliveryDiagnosticsRouteOptions = {}): Promise<FastifyInstance> {
  const app = Fastify();
  registerDiagnosticsCredentialGate(app);
  await app.register(adminDeliveryDiagnosticsRoutes, {
    prefix: "/admin/v1",
    db: dbThatMustNotBeUsed,
    redis: { ping: async () => "PONG" },
    readQueue: async () => {
      throw new Error("queue must not be read");
    },
    env: process.env,
    failedAttempts: createFixedWindowRateLimiter({ max: 10_000, windowMs: 60_000 }),
    loadSummary: stubSummary,
    loadRunDiagnostic: async () => ({ found: true, diagnostic: partialSuccessDiagnostic() }),
    ...extra,
  });
  return app;
}

const scoped = (key = SCOPED_KEY) => ({ [DIAGNOSTICS_KEY_HEADER]: key });

test("missing, wrong, truncated, extended, and malformed scoped credentials are rejected with 401", async () => {
  const app = await build();
  for (const url of [`${BASE}/summary`, `${BASE}/ghl-runs?status=failed`, `${BASE}/ghl-runs/run_1`]) {
    assert.equal((await app.inject({ method: "GET", url })).statusCode, 401, `none ${url}`);
    for (const bad of [
      "",
      "wrong-wrong-wrong-wrong-wrong-wrong",
      SCOPED_KEY.slice(0, -1),
      `${SCOPED_KEY}x`,
      `${SCOPED_KEY}, ${SCOPED_KEY}`,
      "short",
      "x".repeat(400),
    ]) {
      const response = await app.inject({ method: "GET", url, headers: scoped(bad) });
      assert.equal(response.statusCode, 401, `${url} with ${bad.length}-char credential`);
      assert.deepEqual(response.json(), { ok: false, error: "Unauthorized" });
    }
  }
  await app.close();
});

test("an unset, unusable, or admin-equal scoped credential fails closed with 503, never open", async () => {
  const app = await build();
  const url = `${BASE}/summary`;
  const previous = process.env[DIAGNOSTICS_KEY_ENV];
  try {
    delete process.env[DIAGNOSTICS_KEY_ENV];
    for (const presented of [SCOPED_KEY, "", "anything-anything-anything-anything"]) {
      const response = await app.inject({ method: "GET", url, headers: scoped(presented) });
      assert.equal(response.statusCode, 503);
      assert.equal(response.json().error, "diagnostics_credential_unavailable");
    }
    process.env[DIAGNOSTICS_KEY_ENV] = "too-short";
    assert.equal((await app.inject({ method: "GET", url, headers: scoped("too-short") })).statusCode, 503);
    process.env[DIAGNOSTICS_KEY_ENV] = ADMIN_KEY;
    assert.equal((await app.inject({ method: "GET", url, headers: scoped(ADMIN_KEY) })).statusCode, 503);
  } finally {
    process.env[DIAGNOSTICS_KEY_ENV] = previous;
  }
  await app.close();
});

test("the valid scoped credential reaches exactly the three diagnostics routes", async () => {
  const app = await build({
    db: {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $executeRaw: async () => 0,
          ghlLiveDeliveryRun: { findMany: async () => [] },
        }),
    } as unknown as PrismaClient,
  });
  const summary = await app.inject({ method: "GET", url: `${BASE}/summary`, headers: scoped() });
  assert.equal(summary.statusCode, 200);
  assert.equal(summary.headers["cache-control"], "no-store");
  const list = await app.inject({ method: "GET", url: `${BASE}/ghl-runs?status=partial_success&limit=25`, headers: scoped() });
  assert.equal(list.statusCode, 200);
  assert.deepEqual(list.json().items, []);
  const detail = await app.inject({ method: "GET", url: `${BASE}/ghl-runs/run_fixture_1`, headers: scoped() });
  assert.equal(detail.statusCode, 200);
  await app.close();
});

test("the scoped run detail is an allowlist projection with no provider identifiers or free text", async () => {
  const app = await build();
  const detail = await app.inject({ method: "GET", url: `${BASE}/ghl-runs/run_fixture_1`, headers: scoped() });
  assert.equal(detail.statusCode, 200);
  const body = detail.json();
  assert.equal(body.redaction.providerIdentifiersIncluded, false);
  assert.equal(body.contact.externalIdPresent, true);
  assert.equal(body.run.status, "partial_success");
  const text = detail.body;
  for (const forbidden of [FIXTURE_PII, "+15555550111", FIXTURE_LOCATION, "contact_1", "wf_fixture", "no pipeline", "owner step failed"]) {
    assert.equal(text.includes(forbidden), false, `scoped detail must not contain ${forbidden}`);
  }
  for (const key of ["externalId", "ghlLocationId", "workflowId", "pipelineId", "pipelineStageId", "summary", "errors", "warnings", "errorMessage", "ghlError", "lastError", "explanation"]) {
    assert.equal(new RegExp(`"${key}"`).test(text), false, `scoped detail must not carry ${key}`);
  }

  const admin = await app.inject({ method: "GET", url: `${BASE}/ghl-runs/run_fixture_1`, headers: { [ADMIN_KEY_HEADER]: ADMIN_KEY } });
  assert.equal(admin.statusCode, 200);
  assert.equal(admin.json().contact.externalId, "contact_1");
  await app.close();
});

test("the scoped credential is limited to the 24h window and a 25 row page", async () => {
  const app = await build();
  for (const url of [`${BASE}/summary?window=7d`, `${BASE}/ghl-runs?status=failed&window=7d`]) {
    const response = await app.inject({ method: "GET", url, headers: scoped() });
    assert.equal(response.statusCode, 403, url);
    assert.equal(response.json().error, "diagnostics_window_not_permitted");
  }
  const page = await app.inject({ method: "GET", url: `${BASE}/ghl-runs?status=failed&limit=50`, headers: scoped() });
  assert.equal(page.statusCode, 403);
  assert.equal(page.json().error, "diagnostics_page_size_not_permitted");
  const adminSeven = await app.inject({ method: "GET", url: `${BASE}/summary?window=7d`, headers: { [ADMIN_KEY_HEADER]: ADMIN_KEY } });
  assert.equal(adminSeven.statusCode, 200);
  await app.close();
});

test("HEAD and other methods are refused for the scoped credential", async () => {
  const app = await build();
  const head = await app.inject({ method: "HEAD", url: `${BASE}/summary`, headers: scoped() });
  assert.equal(head.statusCode, 403);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    const response = await app.inject({ method, url: `${BASE}/summary`, headers: scoped() });
    assert.notEqual(response.statusCode, 200, method);
    assert.ok([403, 404].includes(response.statusCode), `${method} -> ${response.statusCode}`);
  }
  await app.close();
});

test("the scoped credential is never an administrator: it fails the admin check on every channel", async () => {
  const app = Fastify();
  registerDiagnosticsCredentialGate(app);
  let adminHandlerRuns = 0;
  const adminOnly = async (request: Parameters<typeof verifyAdminApiKey>[0], reply: Parameters<typeof verifyAdminApiKey>[1]) => {
    if (!(await verifyAdminApiKey(request, reply))) return;
    adminHandlerRuns += 1;
    return reply.send({ ok: true });
  };
  app.get("/admin/v1/leads", adminOnly);
  app.post("/admin/v1/leads", adminOnly);
  app.delete("/admin/v1/leads/:id", adminOnly);
  app.get("/admin/v1/delivery-runtime-mode", adminOnly);
  app.get("/admin/v1/delivery-diagnostics/summary-alias", adminOnly);

  for (const [method, url, registered] of [
    ["GET", "/admin/v1/leads", true],
    ["POST", "/admin/v1/leads", true],
    ["DELETE", "/admin/v1/leads/abc", true],
    ["GET", "/admin/v1/delivery-runtime-mode", true],
    ["GET", "/admin/v1/delivery-diagnostics/summary-alias", true],
    ["GET", "/admin/v1/delivery-diagnostics/summary/", false],
    ["GET", "/admin/v1/does-not-exist", false],
  ] as const) {
    const onlyScoped = await app.inject({ method, url, headers: scoped() });
    assert.equal(onlyScoped.statusCode, 403, `${method} ${url}`);
    assert.equal(onlyScoped.json().error, "diagnostics_route_not_permitted");

    const asAdminHeader = await app.inject({ method, url, headers: { [ADMIN_KEY_HEADER]: SCOPED_KEY } });
    assert.equal(asAdminHeader.statusCode, registered ? 401 : 404, `${method} ${url} scoped key in admin header`);

    const both = await app.inject({ method, url, headers: { ...scoped(), [ADMIN_KEY_HEADER]: "not-the-admin-key" } });
    assert.equal(both.statusCode, registered ? 401 : 404, `${method} ${url} with wrong admin header and valid scoped header`);
  }
  assert.equal(adminHandlerRuns, 0);

  const realAdmin = await app.inject({ method: "GET", url: "/admin/v1/leads", headers: { [ADMIN_KEY_HEADER]: ADMIN_KEY } });
  assert.equal(realAdmin.statusCode, 200);
  assert.equal(adminHandlerRuns, 1);
  await app.close();
});

test("administrator access to the diagnostics routes is unchanged", async () => {
  const app = await build();
  const headers = { [ADMIN_KEY_HEADER]: ADMIN_KEY };
  assert.equal((await app.inject({ method: "GET", url: `${BASE}/summary`, headers })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: `${BASE}/summary`, headers: { [ADMIN_KEY_HEADER]: "wrong" } })).statusCode, 401);
  const previous = process.env.ADMIN_API_KEY;
  delete process.env.ADMIN_API_KEY;
  try {
    assert.equal((await app.inject({ method: "GET", url: `${BASE}/summary` })).statusCode, 503);
  } finally {
    process.env.ADMIN_API_KEY = previous;
  }
  await app.close();
});

test("bad guesses are rate limited per client without locking out the valid credential", async () => {
  const app = await build({ failedAttempts: createFixedWindowRateLimiter({ max: 2, windowMs: 60_000 }) });
  const url = `${BASE}/summary`;
  const statuses: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    statuses.push((await app.inject({ method: "GET", url, headers: scoped(`wrong-wrong-wrong-wrong-wrong-${i}`) })).statusCode);
  }
  assert.deepEqual(statuses, [401, 401, 429, 429]);
  const limited = await app.inject({ method: "GET", url, headers: scoped("wrong-wrong-wrong-wrong-wrong-9") });
  assert.ok(Number(limited.headers["retry-after"]) >= 1);
  assert.equal((await app.inject({ method: "GET", url, headers: scoped() })).statusCode, 200);
  await app.close();
});

test("successful scoped reads have their own rate limit and concurrency gate", async () => {
  const limited = await build({ scopedLimiter: createFixedWindowRateLimiter({ max: 1, windowMs: 60_000 }) });
  assert.equal((await limited.inject({ method: "GET", url: `${BASE}/summary`, headers: scoped() })).statusCode, 200);
  const second = await limited.inject({ method: "GET", url: `${BASE}/summary`, headers: scoped() });
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().error, "rate_limited");
  const adminStillWorks = await limited.inject({ method: "GET", url: `${BASE}/summary`, headers: { [ADMIN_KEY_HEADER]: ADMIN_KEY } });
  assert.equal(adminStillWorks.statusCode, 200);
  await limited.close();
});

test("credentials never reach the log output, on success or failure", async () => {
  const captured: string[] = [];
  const originals = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  for (const level of ["log", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => {
      captured.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
    };
  }
  const app = Fastify({ logger: { level: "info", stream: { write: (line: string) => void captured.push(line) } } });
  registerDiagnosticsCredentialGate(app);
  await app.register(adminDeliveryDiagnosticsRoutes, {
    prefix: "/admin/v1",
    db: dbThatMustNotBeUsed,
    redis: { ping: async () => "PONG" },
    readQueue: async () => {
      throw new Error("unused");
    },
    env: process.env,
    loadSummary: stubSummary,
  });
  try {
    await app.inject({ method: "GET", url: `${BASE}/summary`, headers: scoped() });
    await app.inject({ method: "GET", url: `${BASE}/summary`, headers: scoped("wrong-wrong-wrong-wrong-wrong-wrong") });
    await app.inject({ method: "GET", url: "/admin/v1/leads", headers: scoped() });
    await app.inject({ method: "GET", url: `${BASE}/summary`, headers: { [ADMIN_KEY_HEADER]: ADMIN_KEY } });
  } finally {
    Object.assign(console, originals);
    await app.close();
  }
  const output = captured.join("\n");
  assert.ok(output.length > 0, "the test must observe log output");
  assert.equal(output.includes(SCOPED_KEY), false);
  assert.equal(output.includes(ADMIN_KEY), false);
  assert.equal(output.includes("wrong-wrong-wrong-wrong-wrong-wrong"), false);
});

test("the real application closes every non-allowlisted route to the scoped credential", async () => {
  const registered: Array<{ method: string; url: string }> = [];
  const onInit = (message: unknown) => {
    (message as { fastify: FastifyInstance }).fastify.addHook("onRoute", (route) => {
      for (const method of [route.method].flat()) registered.push({ method: String(method), url: route.url });
    });
  };
  diagnosticsChannel.subscribe("fastify.initialization", onInit);
  const { buildApp } = await import("../app.js");
  let app: FastifyInstance;
  try {
    app = await buildApp();
  } finally {
    diagnosticsChannel.unsubscribe("fastify.initialization", onInit);
  }
  await app.ready();
  try {
    assert.ok(registered.length > 300, `expected the full route table, saw ${registered.length}`);
    const allowed = new Set(DIAGNOSTICS_ROUTE_ALLOWLIST.map((grant) => `${grant.method} ${grant.pattern}`));
    const permittedSeen = new Set<string>();
    let checked = 0;
    for (const route of registered) {
      const key = `${route.method} ${route.url}`;
      if (allowed.has(key)) {
        permittedSeen.add(key);
        continue;
      }
      const url = route.url.replace(/:[A-Za-z0-9_]+/g, "x").replace(/\*/g, "x");
      const response = await app.inject({ method: route.method as "GET", url, headers: { [DIAGNOSTICS_KEY_HEADER]: SCOPED_KEY } });
      assert.equal(response.statusCode, 403, `${key} must refuse the scoped credential`);
      if (route.method !== "HEAD") assert.equal(response.json().error, "diagnostics_route_not_permitted", key);
      checked += 1;
    }
    assert.ok(checked > 300);
    assert.equal(permittedSeen.size, allowed.size, "every allowlisted route exists in the real application");
  } finally {
    await app.close();
  }
});
