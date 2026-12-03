// What scripts/restore.sh accepts as a backup (independent audit 2026-12-01): a sound FoodTracker database whose schema is exactly what
// the app's own migrations create. An older backup (fewer migrations) is fine; extra triggers, views, tables or indexes, a changed table,
// a foreign migration history or a newer app's file are refused, and so is anything that is not a database at all.
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MIGRATIONS_FOLDER, openDatabase } from '../../src/server/db.ts';
import { checkRestoreCandidate } from '../../src/server/restoreCheck.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'restore-check-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A real database made by the app (all migrations, or only the first `count`), with a row in it. */
function appDatabase(name: string, count?: number): string {
  let folder = DEFAULT_MIGRATIONS_FOLDER;
  if (count !== undefined) {
    folder = join(dir, `migrations-${count}`);
    cpSync(DEFAULT_MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    journal.entries = journal.entries.slice(0, count);
    writeFileSync(journalPath, JSON.stringify(journal));
  }
  const path = join(dir, name);
  const opened = openDatabase(path, folder);
  opened.sqlite.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES ('a', 'alice', 'x', 1)").run();
  opened.sqlite.pragma('journal_mode = DELETE');
  opened.close();
  return path;
}

const tamper = (path: string, sql: string) => {
  const db = new Database(path);
  db.exec(sql);
  db.close();
};

describe('checkRestoreCandidate', () => {
  it('accepts a database made by this app, and an older one made before the newest migrations', () => {
    expect(checkRestoreCandidate(appDatabase('current.db')).migrations).toBeGreaterThanOrEqual(4);
    expect(checkRestoreCandidate(appDatabase('old.db', 2)).migrations).toBe(2);
  });

  it('refuses an extra trigger, view, table or index, or a changed table, and names it', () => {
    const cases: [string, RegExp][] = [
      ["CREATE TRIGGER sneaky AFTER INSERT ON users BEGIN UPDATE users SET password_hash = 'x'; END;", /unexpected trigger "sneaky"/],
      ['CREATE VIEW everything AS SELECT * FROM users;', /unexpected view "everything"/],
      ['CREATE TABLE extra (x);', /unexpected table "extra"/],
      ['CREATE INDEX extra_idx ON users (created_at);', /unexpected index "extra_idx"/],
      ['ALTER TABLE users ADD COLUMN extra text;', /changed table "users"/],
    ];
    for (const [sql, message] of cases) {
      const path = appDatabase(`t${cases.findIndex((c) => c[0] === sql)}.db`);
      tamper(path, sql);
      expect(() => checkRestoreCandidate(path), sql).toThrow(message);
    }
    const dropped = appDatabase('dropped.db');
    tamper(dropped, 'DROP INDEX food_item_barcode_idx;');
    expect(() => checkRestoreCandidate(dropped)).toThrow(/missing index "food_item_barcode_idx"/);
  });

  it('refuses a foreign or newer migration history, a database that is not FoodTracker\'s, and a file that is not a database', () => {
    const foreign = appDatabase('foreign.db');
    tamper(foreign, 'UPDATE __drizzle_migrations SET created_at = created_at + 1 WHERE created_at = (SELECT min(created_at) FROM __drizzle_migrations);');
    expect(() => checkRestoreCandidate(foreign)).toThrow(/migration history does not match/);
    const otherFile = appDatabase('other-file.db');
    tamper(otherFile, "UPDATE __drizzle_migrations SET hash = 'not-this-apps' WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations);");
    expect(() => checkRestoreCandidate(otherFile)).toThrow(/migration history does not match/);

    const newer = appDatabase('newer.db');
    tamper(newer, "INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('future', 9999999999999);");
    expect(() => checkRestoreCandidate(newer)).toThrow(/NEWER version/);

    const other = join(dir, 'other.db');
    tamper(other, 'CREATE TABLE notes (x);');
    expect(() => checkRestoreCandidate(other)).toThrow(/not a FoodTracker backup/);

    const text = join(dir, 'text.db');
    writeFileSync(text, 'this is not a database at all, just some text '.repeat(200));
    expect(() => checkRestoreCandidate(text)).toThrow(/could not be (opened|read)/);

    const truncated = join(dir, 'truncated.db');
    copyFileSync(appDatabase('full.db'), truncated);
    writeFileSync(truncated, readFileSync(truncated).subarray(0, 1000));
    expect(() => checkRestoreCandidate(truncated)).toThrow();
  });

  it('opens the file read-only: checking changes nothing in it', () => {
    const path = appDatabase('untouched.db');
    const before = readFileSync(path);
    checkRestoreCandidate(path);
    expect(readFileSync(path).equals(before)).toBe(true);
  });
});
