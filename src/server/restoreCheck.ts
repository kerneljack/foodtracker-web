// Checks a database file BEFORE scripts/restore.sh puts it in service (independent audit 2026-12-01: restore used to check only
// that the file was sound and had three table names). Run inside the container:
//   node src/server/restoreCheck.ts /data/restore-incoming.db
//
// A FoodTracker database is exactly what its migrations made it: its schema (every table, index, trigger and view, with its SQL) must
// equal the schema produced by applying the same migrations, in the same order, to an empty database. So an older backup (fewer
// migrations) is accepted and upgraded when the app starts, while a file with an extra trigger, view, table or index, or a changed
// one, is refused. The file is opened read-only and nothing in it is run.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { DEFAULT_MIGRATIONS_FOLDER } from './db.ts';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface SchemaObject {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

const MIGRATIONS_TABLE = '__drizzle_migrations';
const key = (o: SchemaObject) => `${o.type} ${o.name}`;
const describe = (o: SchemaObject) => `${o.type} "${o.name}"`;

function schemaOf(db: Database.Database): SchemaObject[] {
  return (db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all() as SchemaObject[]).filter(
    (o) => !o.name.startsWith('sqlite_') && o.name !== MIGRATIONS_TABLE && o.tbl_name !== MIGRATIONS_TABLE,
  );
}

/** Throws an Error whose message says why the file must not be restored; returns how many migrations it has. */
export function checkRestoreCandidate(path: string, migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER): { migrations: number } {
  let candidate: Database.Database;
  try {
    candidate = new Database(path, { readonly: true, fileMustExist: true });
  } catch (error) {
    throw new Error(`The backup could not be opened as a database (${(error as Error).message}).`);
  }
  try {
    let integrity: unknown;
    try {
      integrity = candidate.pragma('integrity_check', { simple: true });
    } catch (error) {
      throw new Error(`The backup could not be read as a database (${(error as Error).message}).`);
    }
    if (integrity !== 'ok') throw new Error(`The backup failed its integrity check: ${String(integrity)}`);

    const hasMigrations = candidate.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(MIGRATIONS_TABLE);
    if (!hasMigrations) throw new Error('This is not a FoodTracker backup (it has no migration record).');
    const applied = (candidate.prepare(`SELECT hash, created_at AS createdAt FROM "${MIGRATIONS_TABLE}" ORDER BY created_at`).all() as { hash: string; createdAt: number }[]).map((r) => ({ hash: String(r.hash), when: Number(r.createdAt) }));

    const journal = (JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as { entries: JournalEntry[] }).entries;
    if (applied.length === 0) throw new Error('This is not a FoodTracker backup (no migration has been applied to it).');
    if (applied.length > journal.length) {
      throw new Error(`The backup was made by a NEWER version of the app (${applied.length} migrations; this version knows ${journal.length}). Update the app first.`);
    }
    // The migrator records each migration's journal time and the SHA-256 of its file: both must be this app's.
    applied.forEach((row, i) => {
      const entry = journal[i]!;
      const hash = createHash('sha256').update(readFileSync(join(migrationsFolder, `${entry.tag}.sql`), 'utf8')).digest('hex');
      if (row.when !== entry.when || row.hash !== hash) throw new Error(`The backup's migration history does not match this app's (migration ${i + 1}). It was not made by this app.`);
    });

    // The reference: the same migrations, applied to an empty database.
    const reference = new Database(':memory:');
    try {
      for (const entry of journal.slice(0, applied.length)) {
        const sql = readFileSync(join(migrationsFolder, `${entry.tag}.sql`), 'utf8');
        for (const statement of sql.split('--> statement-breakpoint')) if (statement.trim() !== '') reference.exec(statement);
      }
      const expected = new Map(schemaOf(reference).map((o) => [key(o), o]));
      const actual = schemaOf(candidate);
      const problems: string[] = [];
      for (const o of actual) {
        const want = expected.get(key(o));
        if (!want) problems.push(`an unexpected ${describe(o)}`);
        else if (want.sql !== o.sql || want.tbl_name !== o.tbl_name) problems.push(`a changed ${describe(o)}`);
        expected.delete(key(o));
      }
      for (const o of expected.values()) problems.push(`a missing ${describe(o)}`);
      if (problems.length > 0) throw new Error(`The backup's database structure is not what this app creates: ${problems.slice(0, 5).join(', ')}${problems.length > 5 ? ', ...' : ''}.`);
    } finally {
      reference.close();
    }

    const broken = candidate.pragma('foreign_key_check') as unknown[];
    if (broken.length > 0) throw new Error(`The backup has ${broken.length} broken reference(s) between its rows.`);
    return { migrations: applied.length };
  } finally {
    candidate.close();
  }
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file || process.argv.length > 3) {
    console.error('Usage: node src/server/restoreCheck.ts <database-file>');
    process.exit(2);
  }
  try {
    const { migrations } = checkRestoreCandidate(file);
    console.log(`The backup is a valid FoodTracker database (${migrations} migration(s); any newer ones run when the app starts).`);
  } catch (error) {
    console.error(`${(error as Error).message} Nothing was changed.`);
    process.exit(1);
  }
}
