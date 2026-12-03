// The real Argon2id implementation (Node's built-in crypto.argon2). Slow by design (~250 ms per
// hash), so the rest of the suite uses a fake hasher and only this file pays for real hashing.
import { argon2Sync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CURRENT_PARAMS, dummyHash, hashPassword, needsRehash, verifyPassword } from '../../src/server/auth/password.ts';

const PHC = /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;

/** A valid hash made with other parameters, built independently of the code under test. */
function hashWith(password: string, memory: number, passes: number, parallelism = 1): string {
  const salt = randomBytes(16);
  const tag = argon2Sync('argon2id', { message: Buffer.from(password.normalize('NFKC')), nonce: salt, memory, passes, parallelism, tagLength: 32 });
  const b64 = (b: Buffer) => b.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${b64(salt)}$${b64(tag)}`;
}

describe('hashPassword / verifyPassword', () => {
  it('produces a PHC string carrying its own parameters, and verifies the right password only', async () => {
    const phc = await hashPassword('correct horse battery staple');
    expect(phc).toMatch(PHC);
    expect(await verifyPassword('correct horse battery staple', phc)).toBe(true);
    expect(await verifyPassword('correct horse battery stapl', phc)).toBe(false);
    expect(await verifyPassword('Correct horse battery staple', phc)).toBe(false);
    expect(await verifyPassword('', phc)).toBe(false);
  }, 30_000);

  it('uses a fresh random salt each time, and never embeds the password', async () => {
    const [a, b] = await Promise.all([hashPassword('same password'), hashPassword('same password')]);
    expect(a).not.toBe(b);
    expect(a).not.toContain('same password');
    expect(await verifyPassword('same password', a)).toBe(true);
    expect(await verifyPassword('same password', b)).toBe(true);
  }, 30_000);

  it('uses parameters at least as strong as OWASP\'s minimum (19 MiB, 2 passes)', () => {
    expect(CURRENT_PARAMS.memory).toBeGreaterThanOrEqual(19456);
    expect(CURRENT_PARAMS.passes).toBeGreaterThanOrEqual(2);
    expect(CURRENT_PARAMS.tagLength).toBeGreaterThanOrEqual(32);
  });

  it('is deliberately slow, but not unusably so', async () => {
    const started = performance.now();
    await hashPassword('timing');
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThan(50);
    expect(elapsed).toBeLessThan(5000);
  }, 30_000);

  it('treats canonically-equivalent unicode as the same password (NFKC)', async () => {
    const composed = 'café pass'; // e-acute as one code point
    const decomposed = 'café pass'; // e + combining acute
    const phc = await hashPassword(composed);
    expect(composed).not.toBe(decomposed);
    expect(await verifyPassword(decomposed, phc)).toBe(true);
    expect(await verifyPassword('cafe pass', phc)).toBe(false);
  }, 30_000);

  it('handles long passwords, spaces and non-ASCII', async () => {
    const long = 'p'.repeat(1024);
    expect(await verifyPassword(long, await hashPassword(long))).toBe(true);
    const odd = '  spaces and 🍕 emoji  ';
    expect(await verifyPassword(odd, await hashPassword(odd))).toBe(true);
    expect(await verifyPassword(odd.trim(), await hashPassword(odd))).toBe(false);
  }, 30_000);

  it('runs many hashes at once without failing (memory use is bounded by a queue)', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => hashPassword(`password ${i}`)));
    expect(new Set(results).size).toBe(8);
    expect(await verifyPassword('password 5', results[5]!)).toBe(true);
  }, 60_000);
});

describe('verifying older or damaged stored hashes', () => {
  it('verifies a hash made with weaker parameters and flags it for re-hashing', async () => {
    const weak = hashWith('old password', 8192, 2);
    expect(await verifyPassword('old password', weak)).toBe(true);
    expect(await verifyPassword('other', weak)).toBe(false);
    expect(needsRehash(weak)).toBe(true);
  });

  it('does not flag a current hash', async () => {
    expect(needsRehash(await hashPassword('x'))).toBe(false);
  }, 30_000);

  it('flags a hash with fewer passes or less memory, and one that cannot be parsed', () => {
    expect(needsRehash(hashWith('x', 65536, 2))).toBe(true);
    expect(needsRehash(hashWith('x', 32768, 3))).toBe(true);
    expect(needsRehash('not a hash')).toBe(true);
  });

  it.each([
    ['empty string', ''],
    ['plain text', 'password123'],
    ['a different algorithm', '$argon2i$v=19$m=65536,t=3,p=1$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g'],
    ['wrong version', '$argon2id$v=16$m=65536,t=3,p=1$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g'],
    ['missing parts', '$argon2id$v=19$m=65536,t=3,p=1$c29tZXNhbHRzb21lc2FsdA'],
    ['a bcrypt hash', '$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234'],
    ['the fake test format', 'fake$whatever'],
  ])('returns false, never throws, for %s', async (_label, stored) => {
    await expect(verifyPassword('anything', stored)).resolves.toBe(false);
  });

  it('refuses parameters that would allocate absurd memory, without trying (no DoS from a corrupt row)', async () => {
    const started = performance.now();
    const huge = '$argon2id$v=19$m=4194304,t=3,p=1$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g'; // 4 GiB
    expect(await verifyPassword('x', huge)).toBe(false);
    expect(await verifyPassword('x', huge.replace('t=3', 't=999'))).toBe(false);
    expect(await verifyPassword('x', huge.replace('m=4194304', 'm=19456').replace('p=1', 'p=64'))).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('enforces its limits even for hashes that WOULD verify: the stored parameters are not trusted blindly', async () => {
    // Each of these is a genuinely correct hash of 'pw', just with parameters beyond our bounds.
    expect(await verifyPassword('pw', hashWith('pw', 8192, 2, 4))).toBe(true); // at the limit: accepted
    expect(await verifyPassword('pw', hashWith('pw', 8192, 10, 1))).toBe(true); // at the limit: accepted
    expect(await verifyPassword('pw', hashWith('pw', 8192, 2, 8))).toBe(false); // too many lanes
    expect(await verifyPassword('pw', hashWith('pw', 8192, 11, 1))).toBe(false); // too many passes
  });

  it('rejects a tag that is too short to be meaningful', async () => {
    const stored = '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$YWJj';
    expect(await verifyPassword('abc', stored)).toBe(false);
  });
});

describe('dummyHash (equalises login timing for unknown users)', () => {
  it('is a real current-parameter hash that no real password matches, computed once', async () => {
    const first = await dummyHash();
    expect(first).toMatch(PHC);
    expect(await dummyHash()).toBe(first);
    expect(await verifyPassword('password', first)).toBe(false);
    expect(await verifyPassword('', first)).toBe(false);
  }, 30_000);
});
