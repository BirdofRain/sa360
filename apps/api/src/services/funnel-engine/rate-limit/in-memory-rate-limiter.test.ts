import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { InMemoryFunnelRateLimiter } from "./in-memory-rate-limiter.js";

describe("InMemoryFunnelRateLimiter", () => {
  const t0 = new Date("2026-12-14T15:00:00.000Z");

  it("allows up to the limit, then reports a retry-after, then resets after the window", () => {
    const limiter = new InMemoryFunnelRateLimiter();
    for (let i = 0; i < 3; i += 1) assert.deepEqual(limiter.consume("k", 3, 60_000, t0), { allowed: true });
    const blocked = limiter.consume("k", 3, 60_000, new Date(t0.getTime() + 10_000));
    assert.deepEqual(blocked, { allowed: false, retryAfterSeconds: 50 });
    assert.deepEqual(limiter.consume("k", 3, 60_000, new Date(t0.getTime() + 60_000)), { allowed: true });
  });

  it("isolates keys and bounds memory", () => {
    const limiter = new InMemoryFunnelRateLimiter(10);
    assert.equal(limiter.consume("a", 1, 60_000, t0).allowed, true);
    assert.equal(limiter.consume("a", 1, 60_000, t0).allowed, false);
    assert.equal(limiter.consume("b", 1, 60_000, t0).allowed, true);
    for (let i = 0; i < 100; i += 1) limiter.consume(`flood_${i}`, 1, 60_000, t0);
    assert.ok(limiter.size() <= 10);
  });
});
