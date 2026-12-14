import { deepFreezeAttribution } from "../attribution/attribution-capture.js";
import type { FunnelSession } from "../types.js";
import type { FunnelSessionRepository } from "./funnel-session.repository.js";

export const DEFAULT_MAX_SESSIONS = 5_000;

function snapshot(session: FunnelSession): FunnelSession {
  const copy = structuredClone(session);
  copy.attribution.firstTouch = deepFreezeAttribution(copy.attribution.firstTouch);
  if (copy.attribution.lastObserved) {
    copy.attribution.lastObserved = deepFreezeAttribution(copy.attribution.lastObserved);
  }
  return copy;
}

/**
 * Process-local session store. Reads and writes copy, so a caller can never
 * mutate stored state or share an object between two sessions. Nothing is
 * written to Redis, a database, or disk.
 */
export class InMemoryFunnelSessionRepository implements FunnelSessionRepository {
  private readonly sessions = new Map<string, FunnelSession>();

  constructor(
    private readonly maxSessions = DEFAULT_MAX_SESSIONS,
    private readonly clock: () => Date = () => new Date()
  ) {}

  async getByTokenHash(tokenHash: string): Promise<FunnelSession | null> {
    const stored = this.sessions.get(tokenHash);
    return stored ? snapshot(stored) : null;
  }

  async create(session: FunnelSession): Promise<"created" | "exists" | "capacity"> {
    if (this.sessions.has(session.tokenHash)) return "exists";
    if (this.sessions.size >= this.maxSessions) {
      await this.sweepExpired(this.clock());
      if (this.sessions.size >= this.maxSessions) return "capacity";
    }
    this.sessions.set(session.tokenHash, snapshot(session));
    return "created";
  }

  async compareAndSet(tokenHash: string, expectedRevision: number, next: FunnelSession): Promise<boolean> {
    const stored = this.sessions.get(tokenHash);
    if (!stored || stored.revision !== expectedRevision) return false;
    if (next.tokenHash !== tokenHash || next.sessionId !== stored.sessionId) return false;
    if (next.revision <= stored.revision) return false;
    if (JSON.stringify(next.attribution.firstTouch) !== JSON.stringify(stored.attribution.firstTouch)) return false;
    if (stored.status === "completed" && next.status !== "completed") return false;
    if (stored.funnelKey !== next.funnelKey || stored.funnelVersion !== next.funnelVersion || stored.host !== next.host) {
      return false;
    }
    this.sessions.set(tokenHash, snapshot(next));
    return true;
  }

  async delete(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }

  async sweepExpired(now: Date): Promise<number> {
    let removed = 0;
    for (const [key, session] of this.sessions) {
      if (Date.parse(session.expiresAt) <= now.getTime()) {
        this.sessions.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  size(): number {
    return this.sessions.size;
  }
}
