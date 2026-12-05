// The online backup (src/server/backup.ts): consistent while the app has the database open, checked,
// self-contained, private, never overwriting — and restorable by simply putting the file back.
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDataAccess } from '../../src/server/data/index.ts';
import { openDatabase } from '../../src/server/db.ts';
import { backupDatabase } from '../../src/server/backup.ts';
import { createTestDatabase, macros, newUser, type TestDatabase } from './helpers.ts';

let td: TestDatabase;
let out: string;
beforeEach(() => {
  td = createTestDatabase();
  out = mkdtempSync(join(tmpdir(), 'ft-backup-'));
});
afterEach(() => {
  td.cleanup();
  rmSync(out, { recursive: true, force: true });
});

describe('backupDatabase', () => {
  it('copies a live WAL database, including what is only in the -wal file, as one private file', async () => {
    const user = newUser(td, 'alice');
    td.data.foods.create(user.id, { name: 'Oats', ...macros(), nutrientFacts: [{ name: 'Sodium', value: 4, unit: 'mg' }] });
    expect(existsSync(`${td.path}-wal`)).toBe(true); // the app has it open; recent writes are in the WAL

    const dest = join(out, 'sub', 'backup.db');
    const result = await backupDatabase(td.path, dest);
    expect(result.path).toBe(dest);
    expect(result.bytes).toBe(statSync(dest).size);
    expect(statSync(dest).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(out, 'sub'))).toEqual(['backup.db']); // nothing beside it: no -wal / -shm

    // restoring is putting the file back: it opens, migrates (nothing to do), and holds the same data
    const restored = openDatabase(dest);
    try {
      const data = createDataAccess(restored.db);
      const alice = data.users.findByUsername('alice')!;
      expect(data.foods.listActive(alice.id).map((f) => [f.name, f.nutrientFacts.map((n) => n.name)])).toEqual([['Oats', ['Sodium']]]);
      expect(data.categories.list(alice.id)).toHaveLength(4);
    } finally {
      restored.close();
    }
  });

  it('is not disturbed by the app writing at the same time', async () => {
    const user = newUser(td, 'alice');
    const writer = setInterval(() => td.data.foods.create(user.id, { name: `F${Math.random()}`, ...macros(), nutrientFacts: [] }), 1);
    try {
      for (let i = 0; i < 3; i++) await backupDatabase(td.path, join(out, `b${i}.db`));
    } finally {
      clearInterval(writer);
    }
    for (let i = 0; i < 3; i++) {
      const copy = new Database(join(out, `b${i}.db`), { readonly: true });
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
      copy.close();
    }
  });

  it('never overwrites an existing file', async () => {
    const dest = join(out, 'precious.db');
    writeFileSync(dest, 'do not touch');
    await expect(backupDatabase(td.path, dest)).rejects.toThrow(/already exists/);
    expect(existsSync(dest)).toBe(true);
    expect(statSync(dest).size).toBe('do not touch'.length);
  });

  it('leaves no partial file when the source cannot be backed up', async () => {
    const dest = join(out, 'never.db');
    await expect(backupDatabase(join(out, 'no-such-database.db'), dest)).rejects.toThrow();
    expect(existsSync(dest)).toBe(false);
  });

  it('refuses a source that is not a database', async () => {
    const notADatabase = join(out, 'junk.db');
    writeFileSync(notADatabase, 'this is not an sqlite file at all, just text'.repeat(50));
    await expect(backupDatabase(notADatabase, join(out, 'x.db'))).rejects.toThrow();
    expect(existsSync(join(out, 'x.db'))).toBe(false);
  });
});
