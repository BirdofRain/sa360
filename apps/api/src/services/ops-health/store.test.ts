/**
 * Runs the Valkey store against the local Redis only (database 15), under a
 * unique key prefix that is deleted afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { Redis } from "ioredis";

import { snapshotFixture } from "../../test/ops-health-fixtures.js";
import { createValkeyOpsHealthStore, type ValkeyScripting } from "./store.js";

const url = process.env.SA360_TEST_REDIS_URL?.trim() || "redis://127.0.0.1:6379/15";
const prefix = `sa360:test:ops-health:${randomUUID()}`;
let client: Redis;
let available = false;

before(async () => {
  assert.ok(/127\.0\.0\.1|localhost/.test(url), "store tests must use a local Redis");
  client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null });
  client.on("error", () => undefined);
  try {
    await client.connect();
    await client.ping();
    available = true;
  } catch {
    available = false;
  }
});

after(async () => {
  if (available) {
    const keys = await client.keys(`${prefix}*`);
    if (keys.length > 0) await client.del(...keys);
  }
  client.disconnect();
});

const store = () => createValkeyOpsHealthStore(client as unknown as ValkeyScripting, prefix);

test("the lock admits one holder, and only the holder can release it", async (t) => {
  if (!available) return t.skip("local redis unavailable");
  const s = store();
  const first = await s.acquireLock(5_000);
  assert.ok(first);
  assert.equal(await s.acquireLock(5_000), null);
  await s.releaseLock("not-the-token");
  assert.equal(await s.acquireLock(5_000), null);
  await s.releaseLock(first);
  const second = await s.acquireLock(5_000);
  assert.ok(second);
  await s.releaseLock(second);
});

test("an expired lock can be re-acquired and a stale holder cannot release the new lock", async (t) => {
  if (!available) return t.skip("local redis unavailable");
  const s = store();
  const stale = await s.acquireLock(50);
  assert.ok(stale);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const fresh = await s.acquireLock(5_000);
  assert.ok(fresh);
  await s.releaseLock(stale);
  assert.equal(await s.acquireLock(5_000), null, "stale release must not free the new holder's lock");
  await s.releaseLock(fresh);
});

test("write-if-newer is atomic compare-and-set on generatedAt", async (t) => {
  if (!available) return t.skip("local redis unavailable");
  const s = store();
  const older = snapshotFixture({ generatedAt: "2026-03-01T10:00:00.000Z" });
  const newer = snapshotFixture({ generatedAt: "2026-03-01T10:05:00.000Z" });
  assert.equal(await s.writeLatestIfNewer(newer, 60), true);
  assert.equal(await s.writeLatestIfNewer(older, 60), false);
  assert.equal(await s.writeLatestIfNewer(newer, 60), false, "an equal timestamp is not newer");
  const stored = JSON.parse((await s.readLatest()).raw as string) as { generatedAt: string };
  assert.equal(stored.generatedAt, newer.generatedAt);
  const newest = snapshotFixture({ generatedAt: "2026-03-01T10:10:00.000Z" });
  assert.equal(await s.writeLatestIfNewer(newest, 60), true);
  assert.equal(JSON.parse((await s.readLatest()).raw as string).generatedAt, newest.generatedAt);
});

test("concurrent writers converge on the newest snapshot", async (t) => {
  if (!available) return t.skip("local redis unavailable");
  const s = createValkeyOpsHealthStore(client as unknown as ValkeyScripting, `${prefix}:race`);
  const stamps = Array.from({ length: 12 }, (_, index) => `2026-03-01T11:${String(index).padStart(2, "0")}:00.000Z`);
  await Promise.all([...stamps].reverse().map((generatedAt) => s.writeLatestIfNewer(snapshotFixture({ generatedAt }), 60)));
  assert.equal(JSON.parse((await s.readLatest()).raw as string).generatedAt, stamps.at(-1));
});

test("the latest snapshot has a TTL so a dead collector cannot leave it forever", async (t) => {
  if (!available) return t.skip("local redis unavailable");
  const s = createValkeyOpsHealthStore(client as unknown as ValkeyScripting, `${prefix}:ttl`);
  await s.writeLatestIfNewer(snapshotFixture({ generatedAt: "2026-03-01T12:00:00.000Z" }), 120);
  const ttl = await client.ttl(`${prefix}:ttl:latest`);
  assert.ok(ttl > 0 && ttl <= 120);
});

test("attempt bookkeeping tracks last success separately from last attempt and failures", async (t) => {
  if (!available) return t.skip("local redis unavailable");
  const s = createValkeyOpsHealthStore(client as unknown as ValkeyScripting, `${prefix}:attempt`);
  await s.recordAttempt({ lastAttemptAt: "2026-03-01T12:00:00.000Z", lastOutcome: "success", lastSuccessAt: "2026-03-01T12:00:00.000Z", resetFailures: true });
  await s.recordAttempt({ lastAttemptAt: "2026-03-01T12:05:00.000Z", lastOutcome: "failed", lastFailureAt: "2026-03-01T12:05:00.000Z", lastFailureCode: "build_failed", incrementFailures: true });
  await s.recordAttempt({ lastAttemptAt: "2026-03-01T12:10:00.000Z", lastOutcome: "failed", lastFailureCode: "build_timeout", incrementFailures: true });
  let attempt = await s.readAttempt();
  assert.equal(attempt.lastSuccessAt, "2026-03-01T12:00:00.000Z");
  assert.equal(attempt.lastAttemptAt, "2026-03-01T12:10:00.000Z");
  assert.equal(attempt.lastFailureCode, "build_timeout");
  assert.equal(attempt.consecutiveFailures, 2);
  await s.recordAttempt({ lastAttemptAt: "2026-03-01T12:15:00.000Z", lastOutcome: "success", lastSuccessAt: "2026-03-01T12:15:00.000Z", resetFailures: true });
  attempt = await s.readAttempt();
  assert.equal(attempt.consecutiveFailures, 0);
  assert.equal(attempt.lastSuccessAt, "2026-03-01T12:15:00.000Z");
});

test("a malformed attempt record parses to safe defaults and never echoes free text", async (t) => {
  if (!available) return t.skip("local redis unavailable");
  await client.hset(`${prefix}:bad:attempt`, { lastOutcome: "<script>", lastFailureCode: "has spaces and secrets", consecutiveFailures: "-4", lastSnapshotId: "nope" });
  const s = createValkeyOpsHealthStore(client as unknown as ValkeyScripting, `${prefix}:bad`);
  const attempt = await s.readAttempt();
  assert.equal(attempt.lastOutcome, null);
  assert.equal(attempt.lastFailureCode, null);
  assert.equal(attempt.consecutiveFailures, 0);
  assert.equal(attempt.lastSnapshotId, null);
});
