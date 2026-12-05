// The sessions table access (src/server/data/sessions.ts): store a hash, never a token; sliding
// expiry; bulk invalidation.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, newUser, T0, type TestDatabase } from './helpers.ts';

let td: TestDatabase;
let alice: string;
let bob: string;
beforeEach(() => {
  td = createTestDatabase();
  alice = newUser(td, 'alice').id;
  bob = newUser(td, 'bob').id;
});
afterEach(() => td.cleanup());

const make = (tokenHash: string, userId: string, expiresAt = T0 + 1000, createdAt = T0) =>
  td.data.sessions.create({ tokenHash, userId, createdAt, lastUsedAt: createdAt, expiresAt });

describe('sessions', () => {
  it('finds a live session and returns nothing for an unknown hash', () => {
    make('h1', alice);
    expect(td.data.sessions.findValid('h1', T0 + 500)).toEqual({ tokenHash: 'h1', userId: alice, createdAt: T0, lastUsedAt: T0, expiresAt: T0 + 1000 });
    expect(td.data.sessions.findValid('missing', T0)).toBeNull();
  });

  it('treats a session as expired exactly at its expiry time, and deletes it when found expired', () => {
    make('h1', alice);
    expect(td.data.sessions.findValid('h1', T0 + 999)).not.toBeNull();
    expect(td.data.sessions.findValid('h1', T0 + 1000)).toBeNull();
    expect(td.data.sessions.countForUser(alice)).toBe(0);
  });

  it('touch records use and moves the expiry', () => {
    make('h1', alice);
    td.data.sessions.touch('h1', T0 + 400, T0 + 5000);
    expect(td.data.sessions.findValid('h1', T0 + 1500)).toMatchObject({ lastUsedAt: T0 + 400, expiresAt: T0 + 5000, createdAt: T0 });
  });

  it('delete removes just that session', () => {
    make('h1', alice);
    make('h2', alice);
    td.data.sessions.delete('h1');
    expect(td.data.sessions.findValid('h1', T0)).toBeNull();
    expect(td.data.sessions.findValid('h2', T0)).not.toBeNull();
    td.data.sessions.delete('never-existed'); // harmless
  });

  it('deleteAllForUser signs one user out everywhere and leaves others alone', () => {
    make('a1', alice);
    make('a2', alice);
    make('b1', bob);
    expect(td.data.sessions.deleteAllForUser(alice)).toBe(2);
    expect(td.data.sessions.countForUser(alice)).toBe(0);
    expect(td.data.sessions.countForUser(bob)).toBe(1);
  });

  it('deleteOthersForUser keeps the named session and only that user\'s others go', () => {
    make('a1', alice);
    make('a2', alice);
    make('a3', alice);
    make('b1', bob);
    expect(td.data.sessions.deleteOthersForUser(alice, 'a2')).toBe(2);
    expect(td.data.sessions.findValid('a2', T0)).not.toBeNull();
    expect(td.data.sessions.findValid('a1', T0)).toBeNull();
    expect(td.data.sessions.findValid('b1', T0)).not.toBeNull();
  });

  it('purgeExpired removes only the expired ones', () => {
    make('old', alice, T0 + 10);
    make('edge', alice, T0 + 100);
    make('live', bob, T0 + 10_000);
    expect(td.data.sessions.purgeExpired(T0 + 100)).toBe(2); // expiry <= now counts as expired
    expect(td.data.sessions.countForUser(alice)).toBe(0);
    expect(td.data.sessions.countForUser(bob)).toBe(1);
  });

  it('cannot be created for a user that does not exist', () => {
    expect(() => make('ghost', crypto.randomUUID())).toThrow();
  });

  it('a duplicate token hash is rejected rather than silently replaced', () => {
    make('dup', alice);
    expect(() => make('dup', bob)).toThrow();
    expect(td.data.sessions.findValid('dup', T0)?.userId).toBe(alice);
  });
});
