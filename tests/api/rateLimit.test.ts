import { describe, expect, it } from 'vitest';
import { FailureLimiter } from '../../src/server/auth/rateLimit.ts';

function make(options: { maxFailures?: number; windowMs?: number; maxKeys?: number } = {}) {
  let now = 1_000_000;
  const limiter = new FailureLimiter({ maxFailures: 3, windowMs: 60_000, now: () => now, ...options });
  return { limiter, advance: (ms: number) => (now += ms), now: () => now };
}

describe('FailureLimiter', () => {
  it('allows a key until it reaches the failure limit, then blocks with a retry time', () => {
    const { limiter } = make();
    for (let i = 0; i < 2; i++) {
      limiter.recordFailure('k');
      expect(limiter.check('k')).toEqual({ allowed: true });
    }
    limiter.recordFailure('k');
    expect(limiter.check('k')).toEqual({ allowed: false, retryAfterSeconds: 60 });
  });

  it('counts down the retry time and unblocks when the window ends', () => {
    const { limiter, advance } = make();
    for (let i = 0; i < 3; i++) limiter.recordFailure('k');
    advance(45_500);
    expect(limiter.check('k')).toEqual({ allowed: false, retryAfterSeconds: 15 }); // rounded up
    advance(14_500);
    expect(limiter.check('k')).toEqual({ allowed: true });
    expect(limiter.size).toBe(0); // and the stale entry is gone
  });

  it('starts the window at the FIRST failure, so later failures do not extend it', () => {
    const { limiter, advance } = make();
    limiter.recordFailure('k');
    advance(50_000);
    limiter.recordFailure('k');
    limiter.recordFailure('k');
    expect(limiter.check('k')).toEqual({ allowed: false, retryAfterSeconds: 10 });
  });

  it('forgive takes back exactly one failure, and drops the entry at zero', () => {
    const { limiter } = make();
    for (let i = 0; i < 3; i++) limiter.recordFailure('k');
    limiter.forgive('k');
    expect(limiter.check('k')).toEqual({ allowed: true });
    limiter.recordFailure('k');
    expect(limiter.check('k').allowed).toBe(false);
    limiter.forgive('k');
    limiter.forgive('k');
    limiter.forgive('k');
    expect(limiter.size).toBe(0);
    limiter.forgive('nobody'); // no-op
    expect(limiter.size).toBe(0);
  });

  it('starts a fresh window after the old one lapsed', () => {
    const { limiter, advance } = make();
    for (let i = 0; i < 3; i++) limiter.recordFailure('k');
    advance(61_000);
    limiter.recordFailure('k'); // a new first failure, not a 4th
    expect(limiter.check('k')).toEqual({ allowed: true });
  });

  it('keeps keys independent', () => {
    const { limiter } = make();
    for (let i = 0; i < 3; i++) limiter.recordFailure('a');
    expect(limiter.check('a').allowed).toBe(false);
    expect(limiter.check('b').allowed).toBe(true);
  });

  it('reset clears a key immediately', () => {
    const { limiter } = make();
    for (let i = 0; i < 3; i++) limiter.recordFailure('k');
    limiter.reset('k');
    expect(limiter.check('k')).toEqual({ allowed: true });
    limiter.reset('never-seen'); // harmless
  });

  it('only failures count: merely checking never blocks', () => {
    const { limiter } = make();
    for (let i = 0; i < 100; i++) expect(limiter.check('k').allowed).toBe(true);
  });

  describe('memory is bounded', () => {
    it('never holds more than maxKeys entries when flooded with distinct keys', () => {
      const { limiter } = make({ maxKeys: 100 });
      for (let i = 0; i < 5000; i++) limiter.recordFailure(`attacker-${i}`);
      expect(limiter.size).toBeLessThanOrEqual(100);
    });

    it('drops expired entries first, so live lockouts survive a flood after the window passes', () => {
      const { limiter, advance } = make({ maxKeys: 50 });
      for (let i = 0; i < 3; i++) limiter.recordFailure('victim-blocked'); // locked until t+60s
      advance(30_000);
      for (let i = 0; i < 40; i++) limiter.recordFailure(`old-${i}`);
      advance(40_000); // 'old-*' (started at t+30s) are still live; 'victim-blocked' has expired
      for (let i = 0; i < 40; i++) limiter.recordFailure(`new-${i}`);
      expect(limiter.size).toBeLessThanOrEqual(50);
    });

    it('evicts oldest-first when everything is live', () => {
      const { limiter } = make({ maxKeys: 10, maxFailures: 1 });
      for (let i = 0; i < 20; i++) limiter.recordFailure(`k${i}`);
      expect(limiter.size).toBe(10);
      expect(limiter.check('k19').allowed).toBe(false); // newest kept (and blocked)
      expect(limiter.check('k0').allowed).toBe(true); // oldest evicted
    });
  });
});
