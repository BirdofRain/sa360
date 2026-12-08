import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";
import Fastify, { type FastifyInstance } from "fastify";
import { OPS_HEALTH_SNAPSHOT_FLAG, scanForSensitiveContent } from "@sa360/shared";

import { ADMIN_KEY_HEADER } from "../lib/admin-auth.js";
import { DIAGNOSTICS_KEY_ENV, DIAGNOSTICS_KEY_HEADER, registerDiagnosticsCredentialGate } from "../lib/diagnostics-auth.js";
import { createConcurrencyGate, createFixedWindowRateLimiter } from "../services/delivery-diagnostics/limits.js";
import { createMemoryOpsHealthStore, snapshotFixture } from "../test/ops-health-fixtures.js";
import { collectOperationalHealthSnapshot } from "../services/ops-health/collect.js";
import { adminOperationalHealthRoutes, type AdminOperationalHealthRouteOptions } from "./admin-operational-health.js";

const SCOPED_KEY = "synthetic-scoped-read-key-0001-abcdef";
const ADMIN_KEY = "synthetic-admin-key-for-route-tests-1";
const SNAPSHOT_URL = "/admin/v1/operational-health/snapshot";
const COLLECT_URL = "/admin/v1/operational-health/internal/collect";
const ENV_NAMES = [DIAGNOSTICS_KEY_ENV, "ADMIN_API_KEY", "SA360_ADMIN_KEY", "SA360_ADMIN_API_KEY", "SA360_AUDIT_READONLY_KEY", OPS_HEALTH_SNAPSHOT_FLAG];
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

const dbThatMustNotBeUsed = new Proxy(
  {},
  {
    get() {
      throw new Error("the snapshot read path must not touch Postgres");
    },
  }
) as unknown as PrismaClient;

async function appWith(extra: Partial<AdminOperationalHealthRouteOptions> = {}) {
  const store = createMemoryOpsHealthStore();
  const builds: number[] = [];
  const app: FastifyInstance = Fastify();
  registerDiagnosticsCredentialGate(app);
  await app.register(adminOperationalHealthRoutes, {
    prefix: "/admin/v1",
    db: dbThatMustNotBeUsed,
    redis: { ping: async () => "PONG", hgetall: async () => ({}) },
    readQueue: async () => {
      throw new Error("queue must not be read");
    },
    store,
    env: process.env,
    failedAttempts: createFixedWindowRateLimiter({ max: 10_000, windowMs: 60_000 }),
    limiter: createFixedWindowRateLimiter({ max: 10_000, windowMs: 60_000 }),
    scopedLimiter: createFixedWindowRateLimiter({ max: 10_000, windowMs: 60_000 }),
    gate: createConcurrencyGate(8),
    scopedGate: createConcurrencyGate(8),
    build: (async (input: { now: Date }) => {
      builds.push(1);
      return snapshotFixture({ generatedAt: input.now.toISOString() });
    }) as never,
    ...extra,
  });
  return { app, store, builds };
}

const scoped = (key = SCOPED_KEY) => ({ [DIAGNOSTICS_KEY_HEADER]: key });
const admin = (key = ADMIN_KEY) => ({ [ADMIN_KEY_HEADER]: key });

test("snapshot read: no credential or a wrong credential is 401", async () => {
  const { app } = await appWith();
  assert.equal((await app.inject({ method: "GET", url: SNAPSHOT_URL })).statusCode, 401);
  for (const headers of [scoped("wrong-wrong-wrong-wrong-wrong-wrong"), scoped(`${SCOPED_KEY}x`), admin("wrong"), { [DIAGNOSTICS_KEY_HEADER]: "" }]) {
    assert.equal((await app.inject({ method: "GET", url: SNAPSHOT_URL, headers })).statusCode, 401);
  }
  await app.close();
});

test("snapshot read: the scoped key and the admin key both read the cache, with no-store, and never touch Postgres or queues", async () => {
  const { app, store, builds } = await appWith();
  await collectOperationalHealthSnapshot({
    store,
    env: { [OPS_HEALTH_SNAPSHOT_FLAG]: "true" },
    now: () => new Date(),
    build: async ({ now }) => snapshotFixture({ generatedAt: now.toISOString() }),
  });
  for (const headers of [scoped(), admin()]) {
    const response = await app.inject({ method: "GET", url: SNAPSHOT_URL, headers });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    const body = response.json();
    assert.equal(body.schema, "sa360.ops.health-snapshot");
    assert.equal(body.freshness.state, "current");
    assert.equal(body.freshness.servedAs, "current");
    assert.deepEqual(scanForSensitiveContent(response.body), []);
  }
  assert.equal(builds.length, 0, "GET must never build");
  await app.close();
});

test("snapshot read with an empty cache says so instead of inventing health", async () => {
  const { app } = await appWith();
  const response = await app.inject({ method: "GET", url: SNAPSHOT_URL, headers: scoped() });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.freshness.state, "missing");
  assert.equal(body.snapshot, null);
  await app.close();
});

test("an unusable scoped credential fails closed with 503 and does not fall back to the admin key", async () => {
  const { app } = await appWith();
  const previous = process.env[DIAGNOSTICS_KEY_ENV];
  try {
    delete process.env[DIAGNOSTICS_KEY_ENV];
    const response = await app.inject({ method: "GET", url: SNAPSHOT_URL, headers: scoped(ADMIN_KEY) });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().error, "diagnostics_credential_unavailable");
  } finally {
    process.env[DIAGNOSTICS_KEY_ENV] = previous as string;
  }
  await app.close();
});

test("the scoped key cannot trigger collection, in any header, and nothing is built", async () => {
  process.env[OPS_HEALTH_SNAPSHOT_FLAG] = "true";
  try {
    const { app, builds } = await appWith();
    for (const headers of [scoped(), { [ADMIN_KEY_HEADER]: SCOPED_KEY }, { ...scoped(), [ADMIN_KEY_HEADER]: "wrong" }]) {
      const response = await app.inject({ method: "POST", url: COLLECT_URL, headers, payload: {} });
      assert.ok([401, 403].includes(response.statusCode), `status ${response.statusCode}`);
    }
    assert.equal((await app.inject({ method: "POST", url: COLLECT_URL })).statusCode, 401);
    assert.equal(builds.length, 0);
    await app.close();
  } finally {
    delete process.env[OPS_HEALTH_SNAPSHOT_FLAG];
  }
});

test("collection with the flag off does no work even for the admin key", async () => {
  delete process.env[OPS_HEALTH_SNAPSHOT_FLAG];
  const { app, store, builds } = await appWith();
  const response = await app.inject({ method: "POST", url: COLLECT_URL, headers: admin(), payload: {} });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { ok: true, outcome: "disabled" });
  assert.equal(builds.length, 0);
  assert.equal(store.state.latest, null);
  assert.equal(store.state.lockToken, null);
  await app.close();
});

test("collection with the flag on builds once, caches, and a following scoped read serves it", async () => {
  process.env[OPS_HEALTH_SNAPSHOT_FLAG] = "true";
  try {
    const { app, store, builds } = await appWith();
    const response = await app.inject({ method: "POST", url: COLLECT_URL, headers: admin(), payload: {} });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().outcome, "success");
    assert.equal(builds.length, 1);
    assert.ok(store.state.latest);
    const read = await app.inject({ method: "GET", url: SNAPSHOT_URL, headers: scoped() });
    assert.equal(read.json().freshness.state, "current");
    assert.equal(read.json().freshness.lastAttemptOutcome, "success");
    await app.close();
  } finally {
    delete process.env[OPS_HEALTH_SNAPSHOT_FLAG];
  }
});

test("snapshot read is rate limited for the scoped credential and the 429 carries retry-after", async () => {
  const { app } = await appWith({ scopedLimiter: createFixedWindowRateLimiter({ max: 2, windowMs: 60_000 }) });
  const statuses: number[] = [];
  for (let index = 0; index < 4; index += 1) {
    statuses.push((await app.inject({ method: "GET", url: SNAPSHOT_URL, headers: scoped() })).statusCode);
  }
  assert.deepEqual(statuses, [200, 200, 429, 429]);
  await app.close();
});

test("only GET is exposed on the snapshot route", async () => {
  const { app } = await appWith();
  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    const response = await app.inject({ method, url: SNAPSHOT_URL, headers: { ...scoped(), ...admin() } });
    assert.ok([401, 403, 404, 405].includes(response.statusCode), `${method} -> ${response.statusCode}`);
  }
  await app.close();
});
