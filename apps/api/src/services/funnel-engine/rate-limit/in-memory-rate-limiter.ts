export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface FunnelRateLimiter {
  consume(key: string, limit: number, windowMs: number, now: Date): RateLimitDecision;
}

/**
 * Fixed-window, process-local limiter for the proof of concept. It does not use
 * Redis, so no key can collide with an application namespace. Keys are
 * pre-hashed by the caller and the table is bounded.
 */
export class InMemoryFunnelRateLimiter implements FunnelRateLimiter {
  private readonly windows = new Map<string, { startedAt: number; count: number }>();

  constructor(private readonly maxKeys = 20_000) {}

  consume(key: string, limit: number, windowMs: number, now: Date): RateLimitDecision {
    const at = now.getTime();
    const current = this.windows.get(key);
    if (!current || at - current.startedAt >= windowMs) {
      this.windows.delete(key);
      this.windows.set(key, { startedAt: at, count: 1 });
      this.trim(at, windowMs);
      return { allowed: true };
    }
    if (current.count >= limit) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((current.startedAt + windowMs - at) / 1000)) };
    }
    current.count += 1;
    return { allowed: true };
  }

  private trim(at: number, windowMs: number): void {
    if (this.windows.size <= this.maxKeys) return;
    for (const [key, value] of this.windows) {
      if (at - value.startedAt >= windowMs) this.windows.delete(key);
    }
    while (this.windows.size > this.maxKeys) {
      const oldest = this.windows.keys().next().value;
      if (oldest === undefined) break;
      this.windows.delete(oldest);
    }
  }

  size(): number {
    return this.windows.size;
  }
}
