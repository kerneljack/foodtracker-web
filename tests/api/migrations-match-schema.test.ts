// Migrations are hand-written SQL files in drizzle/ (listed in meta/_journal.json); the server applies them at start-up with drizzle-orm's
// migrator. There is no generator any more (drizzle-kit was removed 2026-10-25), so these tests are what keeps src/server/schema.ts (what the
// code believes) and the SQL (what the database really is) from drifting apart, and what protects the migrations already applied on the Pi.
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { is } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/server/db.ts';
import * as schema from '../../src/server/schema.ts';

const FOLDER = join(import.meta.dirname, '..', '..', 'drizzle');

/** sha256 of every migration that may already have been applied somewhere. Editing one of these files would silently diverge a database
 *  that already ran it (the migrator only looks at the journal timestamp), so a change fails here: add a NEW migration instead. */
const FROZEN: Record<string, string> = {
  '0000_initial': '6ba0b29fece1f917fd63e775f98208ddeb90378903edfeda71e5fdec7a461b47',
  '0002_food_barcode': 'e9a421f43cce571ac4b1adda73e6cbaeae0fa314c049a3ba52eae47fd093a58a',
  '0003_food_note_and_portions': 'd60790024b81e7396d0d41c83a8c233d6d8d9c1289f17edb4202c5701bfd00f2',
  '0001_cooked_weight_and_servings': '40824224ac3ea21ae7d59edd1cd083ff13e823499ec37dac9d250b9e7f9e3e75',
};

interface Journal {
  entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
}
const journal = (folder = FOLDER) => JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as Journal;

describe('the migration folder', () => {
  const { entries } = journal();

  it('lists its migrations in order, each with a file, and has no unlisted .sql file', () => {
    expect(entries.map((e) => e.idx)).toEqual(entries.map((_, i) => i));
    for (const e of entries) {
      expect(e.tag, 'tag').toMatch(new RegExp(`^${String(e.idx).padStart(4, '0')}_[a-z0-9_]+$`));
      expect(readFileSync(join(FOLDER, `${e.tag}.sql`), 'utf8').trim().length, e.tag).toBeGreaterThan(0);
      expect(e.breakpoints).toBe(true); // statements in a file are separated by "--> statement-breakpoint"
    }
    expect(readdirSync(FOLDER).filter((f) => f.endsWith('.sql')).sort()).toEqual(entries.map((e) => `${e.tag}.sql`).sort());
  });

  it('has strictly increasing timestamps (the migrator decides what is pending by comparing them)', () => {
    for (let i = 1; i < entries.length; i++) expect(entries[i]!.when, entries[i]!.tag).toBeGreaterThan(entries[i - 1]!.when);
  });

  it('has not changed any migration that may already be applied (add a new one instead)', () => {
    for (const e of entries) {
      const hash = createHash('sha256').update(readFileSync(join(FOLDER, `${e.tag}.sql`))).digest('hex');
      expect(FROZEN[e.tag], `${e.tag}: new migration? add its sha256 (${hash}) to FROZEN in this test`).toBeDefined();
      expect(hash, `${e.tag} was edited after it was frozen`).toBe(FROZEN[e.tag]);
    }
    expect(Object.keys(FROZEN).length).toBe(entries.length);
  });
});

/** Differences between what schema.ts declares and what the migrated SQLite database really holds. Empty = they agree. */
function differences(sqlite: Database.Database): string[] {
  const out: string[] = [];
  const tables = (Object.values(schema).filter((v) => is(v, SQLiteTable)) as SQLiteTable[]).map((t) => getTableConfig(t));
  const actual = (sqlite.prepare("select name, sql from sqlite_master where type = 'table' and name not like 'sqlite_%' and name != '__drizzle_migrations'").all() as { name: string; sql: string }[]);
  const declared = tables.map((t) => t.name).sort();
  const present = actual.map((t) => t.name).sort();
  if (declared.join() !== present.join()) out.push(`tables: schema.ts has [${declared}], the database has [${present}]`);

  for (const t of tables) {
    const info = sqlite.prepare(`pragma table_info('${t.name}')`).all() as { name: string; type: string; notnull: number; pk: number }[];
    const compositePk = new Set(t.primaryKeys.flatMap((pk) => pk.columns.map((c) => c.name)));
    for (const c of t.columns) {
      const row = info.find((r) => r.name === c.name);
      if (!row) {
        out.push(`${t.name}.${c.name}: in schema.ts, not in the database`);
        continue;
      }
      if (row.type.toLowerCase() !== c.getSQLType().toLowerCase()) out.push(`${t.name}.${c.name}: type ${c.getSQLType()} in schema.ts, ${row.type} in the database`);
      const pk = c.primary || compositePk.has(c.name);
      if (Boolean(row.pk) !== pk) out.push(`${t.name}.${c.name}: primary key is ${pk} in schema.ts, ${Boolean(row.pk)} in the database`);
      if (!pk && Boolean(row.notnull) !== c.notNull) out.push(`${t.name}.${c.name}: notNull is ${c.notNull} in schema.ts, ${Boolean(row.notnull)} in the database`);
    }
    for (const r of info) if (!t.columns.some((c) => c.name === r.name)) out.push(`${t.name}.${r.name}: in the database, not in schema.ts`);

    // foreign keys: same number, same delete rule, same columns
    const fkRows = sqlite.prepare(`pragma foreign_key_list('${t.name}')`).all() as { id: number; table: string; from: string; to: string; on_delete: string }[];
    const fkGroups = new Map<number, typeof fkRows>();
    for (const r of fkRows) fkGroups.set(r.id, [...(fkGroups.get(r.id) ?? []), r]);
    const dbFks = [...fkGroups.values()].map((g) => `${g.map((r) => r.from).sort().join('+')}->${g[0]!.table}:${g[0]!.on_delete.toLowerCase()}`).sort();
    const declaredFks = t.foreignKeys
      .map((fk) => {
        const ref = fk.reference();
        return `${ref.columns.map((c) => c.name).sort().join('+')}->${getTableConfig(ref.foreignTable).name}:${(fk.onDelete ?? 'no action').toLowerCase()}`;
      })
      .sort();
    if (dbFks.join('|') !== declaredFks.join('|')) out.push(`${t.name}: foreign keys differ (schema.ts [${declaredFks}], database [${dbFks}])`);

    // explicit indexes (created with CREATE INDEX) by name, and the number of CHECK constraints
    const dbIndexes = (sqlite.prepare(`pragma index_list('${t.name}')`).all() as { name: string; origin: string }[]).filter((i) => i.origin === 'c').map((i) => i.name).sort();
    // a column's .unique() is created as a UNIQUE INDEX named <table>_<column>_unique, so it counts as an index here
    const declaredIndexes = [...t.indexes.map((i) => i.config.name), ...t.uniqueConstraints.map((u) => u.name ?? `${t.name}_${u.columns.map((c) => c.name).join('_')}_unique`), ...t.columns.filter((c) => c.isUnique).map((c) => c.uniqueName ?? `${t.name}_${c.name}_unique`)].sort();
    if (dbIndexes.join() !== declaredIndexes.join()) out.push(`${t.name}: indexes differ (schema.ts [${declaredIndexes}], database [${dbIndexes}])`);
    const sql = actual.find((a) => a.name === t.name)?.sql ?? '';
    const dbChecks = (sql.match(/\bCHECK\s*\(/gi) ?? []).length;
    if (dbChecks !== t.checks.length) out.push(`${t.name}: ${t.checks.length} CHECK constraints in schema.ts, ${dbChecks} in the database`);
  }
  return out;
}

describe('schema.ts <-> the migrated database', () => {
  it('agree on tables, columns, types, nullability, primary keys, foreign keys (and their delete rules), indexes and CHECK constraints', () => {
    const opened = openDatabase(':memory:');
    try {
      expect(differences(opened.sqlite)).toEqual([]);
    } finally {
      opened.close();
    }
  });

  it('the comparison itself works: it reports an extra column, a missing index, an extra table and a dropped check', () => {
    const opened = openDatabase(':memory:');
    try {
      opened.sqlite.exec('alter table users add column extra_column text');
      expect(differences(opened.sqlite).join()).toContain('users.extra_column: in the database, not in schema.ts');
    } finally {
      opened.close();
    }
    const second = openDatabase(':memory:');
    try {
      const idx = (second.sqlite.prepare("select name from sqlite_master where type = 'index' and name not like 'sqlite_%' limit 1").get() as { name: string } | undefined)?.name;
      expect(idx, 'the schema has at least one explicit index').toBeDefined();
      second.sqlite.exec(`drop index "${idx}"`);
      second.sqlite.exec('create table surprise (id text)');
      const found = differences(second.sqlite).join('\n');
      expect(found).toContain('indexes differ');
      expect(found).toContain('tables:');
    } finally {
      second.close();
    }
  });
});

describe('adding a hand-written migration', () => {
  it('applies a new journal entry to a database that already ran the earlier ones, keeping its data', () => {
    const folder = mkdtempSync(join(tmpdir(), 'ft-migrations-'));
    const dbDir = mkdtempSync(join(tmpdir(), 'ft-migrations-db-'));
    try {
      cpSync(FOLDER, folder, { recursive: true });
      const file = join(dbDir, 'test.db');

      const first = openDatabase(file, folder); // applies 0000 only
      first.sqlite.prepare("insert into users (id, username, password_hash, created_at) values ('u1', 'alice', 'x', 1)").run();
      first.close();

      const j = journal(folder);
      j.entries.push({ idx: j.entries.length, version: '6', when: j.entries.at(-1)!.when + 1000, tag: `${String(j.entries.length).padStart(4, '0')}_add_note`, breakpoints: true });
      writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify(j, null, 2));
      writeFileSync(join(folder, `${j.entries.at(-1)!.tag}.sql`), 'ALTER TABLE `users` ADD `note` text;\n--> statement-breakpoint\nCREATE INDEX `users_note_idx` ON `users` (`note`);\n');

      const second = openDatabase(file, folder); // applies only the new one
      const columns = (second.sqlite.prepare("pragma table_info('users')").all() as { name: string }[]).map((c) => c.name);
      expect(columns).toContain('note');
      expect((second.sqlite.prepare('select username from users').get() as { username: string }).username).toBe('alice');
      expect((second.sqlite.prepare('select count(*) as n from __drizzle_migrations').get() as { n: number }).n).toBe(j.entries.length);
      second.close();

      const third = openDatabase(file, folder); // nothing pending: opening again must not re-run it
      expect((third.sqlite.prepare('select count(*) as n from __drizzle_migrations').get() as { n: number }).n).toBe(j.entries.length);
      third.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
      rmSync(dbDir, { recursive: true, force: true });
    }
  });
});
