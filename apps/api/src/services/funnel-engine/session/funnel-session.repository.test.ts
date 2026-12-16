import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { startSession } from "../testing/funnel-test-harness.js";
import type { FunnelSession } from "../types.js";
import { InMemoryFunnelSessionRepository } from "./in-memory-funnel-session.repository.js";
import { hashSessionToken, isWellFormedSessionToken, mintSession } from "./session-token.js";

function fresh(id = "sess_a", hash = "hash_a"): FunnelSession {
  const { session } = startSession({ campaign_id: "syn_cmp_fex_burial_01" }, { sessionId: id });
  return { ...session, tokenHash: hash };
}

describe("InMemoryFunnelSessionRepository", () => {
  it("creates once per token hash and returns copies, never shared references", async () => {
    const repo = new InMemoryFunnelSessionRepository();
    const session = fresh();
    assert.equal(await repo.create(session), "created");
    assert.equal(await repo.create(session), "exists");
    const a = await repo.getByTokenHash("hash_a");
    const b = await repo.getByTokenHash("hash_a");
    assert.notEqual(a, b);
    a!.answers.zip = "00000";
    assert.equal((await repo.getByTokenHash("hash_a"))!.answers.zip, undefined);
    assert.equal(await repo.getByTokenHash("hash_missing"), null);
  });

  it("compare-and-set succeeds once for a given revision", async () => {
    const repo = new InMemoryFunnelSessionRepository();
    const session = fresh();
    await repo.create(session);
    const next = { ...session, revision: 1, currentStepKey: "age_range" };
    assert.equal(await repo.compareAndSet("hash_a", 0, next), true);
    assert.equal(await repo.compareAndSet("hash_a", 0, { ...session, revision: 1, currentStepKey: "other" }), false);
    assert.equal((await repo.getByTokenHash("hash_a"))!.currentStepKey, "age_range");
  });

  it("refuses writes that change identity, rewind the revision, or alter first touch", async () => {
    const repo = new InMemoryFunnelSessionRepository();
    const session = fresh();
    await repo.create(session);
    const hijack = structuredClone(session);
    hijack.revision = 1;
    hijack.attribution.firstTouch = { ...hijack.attribution.firstTouch, campaign_id: "syn_cmp_other" };
    assert.equal(await repo.compareAndSet("hash_a", 0, hijack), false);
    assert.equal(await repo.compareAndSet("hash_a", 0, { ...session, revision: 0 }), false);
    assert.equal(await repo.compareAndSet("hash_a", 0, { ...session, revision: 1, sessionId: "sess_other" }), false);
    assert.equal(await repo.compareAndSet("hash_a", 0, { ...session, revision: 1, host: "evil.example" }), false);
    assert.equal(await repo.compareAndSet("hash_a", 0, { ...session, revision: 1, tokenHash: "hash_b" }), false);
    assert.equal((await repo.getByTokenHash("hash_a"))!.attribution.firstTouch.campaign_id, "syn_cmp_fex_burial_01");
  });

  it("never reopens a completed session", async () => {
    const repo = new InMemoryFunnelSessionRepository();
    const session = fresh();
    await repo.create(session);
    assert.equal(await repo.compareAndSet("hash_a", 0, { ...session, revision: 1, status: "completed" }), true);
    assert.equal(await repo.compareAndSet("hash_a", 1, { ...session, revision: 2, status: "active" }), false);
  });

  it("returns frozen first touch so callers cannot mutate attribution", async () => {
    const repo = new InMemoryFunnelSessionRepository();
    await repo.create(fresh());
    const loaded = (await repo.getByTokenHash("hash_a"))!;
    assert.throws(() => {
      "use strict";
      (loaded.attribution.firstTouch as { campaign_id?: string }).campaign_id = "x";
    }, TypeError);
  });

  it("is bounded: sweeps expired sessions at capacity, then refuses", async () => {
    let now = new Date("2026-12-14T15:00:00.000Z");
    const repo = new InMemoryFunnelSessionRepository(2, () => now);
    assert.equal(await repo.create(fresh("s1", "h1")), "created");
    assert.equal(await repo.create(fresh("s2", "h2")), "created");
    assert.equal(await repo.create(fresh("s3", "h3")), "capacity");
    now = new Date(now.getTime() + 73 * 3_600_000);
    assert.equal(await repo.create(fresh("s3", "h3")), "created");
    assert.equal(repo.size(), 1);
  });
});

describe("session tokens", () => {
  it("mints 128-bit tokens, hashes them, and keeps the id independent of the secret", () => {
    const a = mintSession();
    const b = mintSession();
    assert.match(a.token, /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(a.token, b.token);
    assert.equal(a.tokenHash, hashSessionToken(a.token));
    assert.match(a.tokenHash, /^[0-9a-f]{64}$/);
    assert.equal(a.sessionId.includes(a.token), false);
    assert.equal(a.tokenHash.includes(a.token), false);
  });

  it("rejects malformed tokens before any lookup", () => {
    for (const value of [undefined, null, 5, "", "short", "a".repeat(65), "a b".padEnd(30, "c"), "é".repeat(22), ["a".repeat(22)]]) {
      assert.equal(isWellFormedSessionToken(value), false, String(value));
    }
    assert.equal(isWellFormedSessionToken(mintSession().token), true);
  });
});
