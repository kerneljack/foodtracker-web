// The admin CLI: the only way an account comes into existence.
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateTemporaryPassword, runCli, type CliDeps } from '../../src/server/cli.ts';
import { argon2Hasher } from '../../src/server/auth/password.ts';
import { makeFakeHasher } from './appHelpers.ts';
import { createTestDatabase, macros, T0, type TestDatabase } from './helpers.ts';

let td: TestDatabase;
beforeEach(() => {
  td = createTestDatabase();
});
afterEach(() => td.cleanup());

function harness(overrides: Partial<CliDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  let n = 0;
  const deps: CliDeps = {
    data: td.data,
    hasher: makeFakeHasher(),
    generatePassword: () => `TempPassword${++n}`,
    now: () => T0,
    ...overrides,
  };
  const run = async (...args: string[]) => ({ code: await runCli(args, { out: (l) => out.push(l), err: (l) => err.push(l) }, deps), out: out.join('\n'), err: err.join('\n') });
  return { run, out, err };
}

describe('user add', () => {
  it('creates the account with the four default categories and prints a one-time password', async () => {
    const { run } = harness();
    const result = await run('user', 'add', 'alice');
    expect(result.code).toBe(0);
    expect(result.out).toContain('TempPassword1');
    expect(result.out).toMatch(/shown once/);
    const user = td.data.users.findByUsername('alice')!;
    expect(user.passwordHash).toBe('fake$TempPassword1');
    expect(td.data.categories.list(user.id).map((c) => c.name)).toEqual(['Breakfast', 'Lunch', 'Dinner', 'Other']);
  });

  it('lowercases the username', async () => {
    const { run } = harness();
    expect((await run('user', 'add', 'Alice')).code).toBe(0);
    expect(td.data.users.findByUsername('alice')).not.toBeNull();
  });

  it('refuses a duplicate (in any case) without changing the existing account or printing a password', async () => {
    const { run } = harness();
    await run('user', 'add', 'alice');
    const before = td.data.users.findByUsername('alice')!.passwordHash;
    const again = await run('user', 'add', 'ALICE');
    expect(again.code).toBe(1);
    expect(again.err).toContain('already exists');
    expect(again.out).not.toContain('TempPassword2');
    expect(td.data.users.findByUsername('alice')!.passwordHash).toBe(before);
  });

  it.each(['', 'has space', 'semi;colon', 'a/b', '-leading-dash', '.dot', 'x'.repeat(33), 'café', 'UPPER space'])('rejects the username %j (exit 2)', async (name) => {
    const { run } = harness();
    const result = await run('user', 'add', ...(name === '' ? [''] : [name]));
    expect(result.code).toBe(2);
    expect(td.data.users.list()).toEqual([]);
  });

  it('accepts the full allowed character set and length', async () => {
    const { run } = harness();
    expect((await run('user', 'add', 'a'.repeat(32))).code).toBe(0);
    expect((await run('user', 'add', 'j.doe_2-x')).code).toBe(0);
  });

  it('needs exactly one username', async () => {
    const { run } = harness();
    expect((await run('user', 'add')).code).toBe(2);
    expect((await run('user', 'add', 'a', 'b')).code).toBe(2);
  });
});

describe('user reset-password', () => {
  it('sets a new temporary password and signs the user out everywhere', async () => {
    const { run } = harness();
    await run('user', 'add', 'alice');
    const user = td.data.users.findByUsername('alice')!;
    td.data.sessions.create({ tokenHash: 's1', userId: user.id, createdAt: T0, lastUsedAt: T0, expiresAt: T0 + 1e9 });
    td.data.sessions.create({ tokenHash: 's2', userId: user.id, createdAt: T0, lastUsedAt: T0, expiresAt: T0 + 1e9 });

    const result = await run('user', 'reset-password', 'alice');
    expect(result.code).toBe(0);
    expect(result.out).toContain('TempPassword2');
    expect(result.out).toContain('2 session(s)');
    expect(td.data.users.findByUsername('alice')!.passwordHash).toBe('fake$TempPassword2');
    expect(td.data.sessions.countForUser(user.id)).toBe(0);
  });

  it('does not touch other users, and reports an unknown user', async () => {
    const { run } = harness();
    await run('user', 'add', 'alice');
    await run('user', 'add', 'bob');
    const bobHash = td.data.users.findByUsername('bob')!.passwordHash;
    await run('user', 'reset-password', 'alice');
    expect(td.data.users.findByUsername('bob')!.passwordHash).toBe(bobHash);
    const missing = await run('user', 'reset-password', 'nobody');
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('No user named "nobody"');
  });
});

describe('user list', () => {
  it('lists accounts alphabetically with their creation date and session count, and never a hash', async () => {
    const { run } = harness();
    await run('user', 'add', 'bob');
    await run('user', 'add', 'alice');
    const alice = td.data.users.findByUsername('alice')!;
    td.data.sessions.create({ tokenHash: 's1', userId: alice.id, createdAt: T0, lastUsedAt: T0, expiresAt: T0 + 1e9 });
    const result = await run('user', 'list');
    const lines = result.out.split('\n').filter((l) => /\bcreated\b/.test(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^alice\tcreated \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\t1 active session\(s\)$/);
    expect(lines[1]).toMatch(/^bob\t.*0 active session\(s\)$/);
    expect(result.out).not.toContain('fake$');
  });

  it('says so when there are none', async () => {
    const { run } = harness();
    const result = await run('user', 'list');
    expect(result.code).toBe(0);
    expect(result.out).toContain('No users yet');
  });
});

describe('user remove', () => {
  async function userWithData(run: ReturnType<typeof harness>['run']) {
    await run('user', 'add', 'alice');
    const user = td.data.users.findByUsername('alice')!;
    const food = td.data.foods.create(user.id, { name: 'Oats', ...macros(), nutrientFacts: [] });
    td.data.entries.create(user.id, { date: T0, portionGrams: 50, categoryId: td.data.categories.list(user.id)[0]!.id, foodId: food.id });
    return user;
  }

  it('refuses without --yes, says what would be deleted, and deletes nothing', async () => {
    const { run } = harness();
    const user = await userWithData(run);
    const result = await run('user', 'remove', 'alice');
    expect(result.code).toBe(1);
    expect(result.err).toContain('1 food(s)');
    expect(result.err).toContain('1 diary entry');
    expect(result.err).toContain('--yes');
    expect(td.data.users.get(user.id)).not.toBeNull();
    expect(td.data.foods.listAll(user.id)).toHaveLength(1);
  });

  it('with --yes deletes the account and all of its data, and nobody else\'s', async () => {
    const { run } = harness();
    const alice = await userWithData(run);
    await run('user', 'add', 'bob');
    const bob = td.data.users.findByUsername('bob')!;
    td.data.foods.create(bob.id, { name: 'Bob food', ...macros(), nutrientFacts: [] });

    const result = await run('user', 'remove', 'alice', '--yes');
    expect(result.code).toBe(0);
    expect(td.data.users.get(alice.id)).toBeNull();
    expect(td.data.foods.listAll(alice.id)).toEqual([]);
    expect(td.data.entries.listAll(alice.id)).toEqual([]);
    expect(td.data.foods.listAll(bob.id)).toHaveLength(1);
  });

  it('reports an unknown user, and a flag alone is not a username', async () => {
    const { run } = harness();
    expect((await run('user', 'remove', 'nobody', '--yes')).code).toBe(1);
    expect((await run('user', 'remove', '--yes')).code).toBe(2);
  });
});

describe('usage', () => {
  it('prints usage and exits 2 for unknown or missing commands', async () => {
    const { run } = harness();
    for (const args of [[], ['user'], ['users', 'list'], ['user', 'frobnicate'], ['help']]) {
      const result = await run(...args);
      expect(result.code, args.join(' ')).toBe(2);
      expect(result.err).toContain('Usage');
    }
    expect(td.data.users.list()).toEqual([]);
  });

  it('rejects a stray argument to list', async () => {
    const { run } = harness();
    expect((await run('user', 'list', 'extra')).code).toBe(2);
  });
});

describe('temporary passwords', () => {
  it('are 20 characters from an unambiguous alphabet, and do not repeat', () => {
    const seen = new Set<string>();
    const chars = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const p = generateTemporaryPassword();
      expect(p).toMatch(/^[A-HJ-NP-Za-km-z2-9]{20}$/); // no 0 O 1 l I
      seen.add(p);
      for (const c of p) chars.add(c);
    }
    expect(seen.size).toBe(500);
    expect(chars.size).toBeGreaterThan(50); // draws on the whole 57-character alphabet
    expect([...chars].some((c) => '0O1lI'.includes(c))).toBe(false);
  });

  it('are printed once and appear nowhere in the database files (only an Argon2id hash is stored)', async () => {
    const { run } = harness({ hasher: argon2Hasher, generatePassword: generateTemporaryPassword });
    const result = await run('user', 'add', 'dave');
    const password = /: (\S{20})$/m.exec(result.out)?.[1];
    expect(password).toBeDefined();

    td.sqlite.pragma('wal_checkpoint(TRUNCATE)');
    const files = [td.path, `${td.path}-wal`].filter(existsSync);
    for (const file of files) expect(readFileSync(file).includes(password!), file).toBe(false);
    expect(td.data.users.findByUsername('dave')!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await argon2Hasher.verify(password!, td.data.users.findByUsername('dave')!.passwordHash)).toBe(true);
  }, 30_000);
});
