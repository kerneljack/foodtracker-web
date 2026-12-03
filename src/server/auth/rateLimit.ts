// In-memory failure limiter (single process, so memory is enough). Only FAILURES count, in a fixed
// window that starts at the first failure. Bounded: an attacker inventing usernames or addresses
// cannot grow it without limit.
export interface LimiterOptions {
  maxFailures: number;
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
}

interface Entry {
  count: number;
  windowStart: number;
}

export class FailureLimiter {
  private readonly entries = new Map<string, Entry>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: LimiterOptions) {
    this.maxFailures = options.maxFailures;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 50_000;
    this.now = options.now ?? Date.now;
  }

  /** Is `key` currently locked out? If so, for how many more seconds. */
  check(key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const entry = this.entries.get(key);
    if (!entry) return { allowed: true };
    const remaining = entry.windowStart + this.windowMs - this.now();
    if (remaining <= 0) {
      this.entries.delete(key);
      return { allowed: true };
    }
    if (entry.count >= this.maxFailures) return { allowed: false, retryAfterSeconds: Math.ceil(remaining / 1000) };
    return { allowed: true };
  }

  recordFailure(key: string): void {
    const now = this.now();
    const entry = this.entries.get(key);
    if (entry && entry.windowStart + this.windowMs > now) {
      entry.count++;
      return;
    }
    this.entries.delete(key); // re-insert so Map order stays oldest-first
    this.entries.set(key, { count: 1, windowStart: now });
    if (this.entries.size > this.maxKeys) this.evict(now);
  }

  /**
   * Takes back one recorded failure. Callers record an attempt BEFORE the slow password check (so
   * concurrent requests cannot all pass `check` first) and forgive it when the attempt succeeds.
   */
  forgive(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.count <= 1) this.entries.delete(key);
    else entry.count--;
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }

  /** Drop expired entries first; if that is not enough, drop the oldest. */
  private evict(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.windowStart + this.windowMs <= now) this.entries.delete(key);
    }
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.maxKeys) break;
      this.entries.delete(key);
    }
  }
}
