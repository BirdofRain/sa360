import type { FunnelSession } from "../types.js";

/**
 * Session storage seam (Phase 0 section 6.7). Phase 1 has one implementation,
 * in process memory. A durable implementation is a later, separately
 * authorized phase.
 */
export interface FunnelSessionRepository {
  getByTokenHash(tokenHash: string): Promise<FunnelSession | null>;
  /** Returns false when the token hash already exists or the store is at capacity. */
  create(session: FunnelSession): Promise<"created" | "exists" | "capacity">;
  /**
   * Atomically replaces the stored session only when its revision still equals
   * `expectedRevision`. Returns false on a lost race. Implementations must also
   * refuse to change `firstTouch` or to reopen a completed session.
   */
  compareAndSet(tokenHash: string, expectedRevision: number, next: FunnelSession): Promise<boolean>;
  delete(tokenHash: string): Promise<void>;
  sweepExpired(now: Date): Promise<number>;
  size(): number;
}
