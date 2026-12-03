// Connection settings and migrations (PLAN Step 4).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDataAccess } from '../../src/server/data/index.ts';
import { openDatabase } from '../../src/server/db.ts';
import { createTestDatabase, macros, newUser, type TestDatabase } from './helpers.ts';

let td: TestDatabase | undefined;
afterEach(() => {
  td?.cleanup();
  td = undefined;
});

describe('database connection', () => {
  it('turns foreign keys on, uses WAL on a file, and sets a busy timeout', () => {
    td = createTestDatabase();
    expect(td.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(td.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(td.sqlite.pragma('busy_timeout', { simple: true })).toBe(5000);
  });

  it('creates every table', () => {
    td = createTestDatabase();
    const tables = (td.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_%' ESCAPE '\\'").all() as { name: string }[])
      .map((r) => r.name)
      .sort();
    expect(tables).toEqual(['food_item', 'meal_category', 'meal_entry', 'nutrient_fact', 'recipe', 'recipe_ingredient', 'sessions', 'users']);
  });

  it('can run in memory', () => {
    const opened = openDatabase(':memory:');
    try {
      const data = createDataAccess(opened.db);
      const user = data.users.create({ username: 'mem', passwordHash: 'x' });
      expect(data.categories.list(user.id)).toHaveLength(4);
    } finally {
      opened.close();
    }
  });
});

describe('migrations', () => {
  it('re-opening an already-migrated database keeps its data and applies nothing twice', () => {
    td = createTestDatabase();
    const user = newUser(td, 'persist');
    td.data.foods.create(user.id, { name: 'Oats', ...macros(), nutrientFacts: [] });
    const applied = () => (td!.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
    const before = applied();
    expect(before).toBeGreaterThan(0);
    td.close();

    const reopened = openDatabase(td.path);
    try {
      const data = createDataAccess(reopened.db);
      expect(data.users.findByUsername('persist')?.id).toBe(user.id);
      expect(data.foods.listActive(user.id).map((f) => f.name)).toEqual(['Oats']);
      expect((reopened.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(before);
    } finally {
      reopened.close();
    }
  });

  it('refuses to start (and does not leak the handle) when the migrations folder is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'foodtracker-nomigr-'));
    try {
      expect(() => openDatabase(join(dir, 'x.db'), join(dir, 'does-not-exist'))).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
