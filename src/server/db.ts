import { resolve } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema.ts';

export type Db = BetterSQLite3Database<typeof schema>;

export interface OpenedDatabase {
  readonly db: Db;
  /** The raw connection — for pragmas, backups and tests; application code goes through `db`. */
  readonly sqlite: Database.Database;
  close(): void;
}

/** The SQL migrations (hand-written, listed in meta/_journal.json). The production image must contain this folder. */
export const DEFAULT_MIGRATIONS_FOLDER = resolve(import.meta.dirname, '../../drizzle');

/**
 * Opens (creating if needed) the SQLite database, applies the connection settings the app depends
 * on, and runs any pending migrations. `path` may be ':memory:' for a throwaway database.
 *
 * Settings, all per-connection:
 *  - foreign_keys = ON   — SQLite ignores foreign keys unless asked; the composite per-user keys
 *                          are what stop one user referencing another's rows.
 *  - journal_mode = WAL  — readers don't block the writer; a no-op for ':memory:'.
 *  - busy_timeout        — wait briefly instead of failing if a backup holds the file.
 *  - synchronous = NORMAL — the standard pairing with WAL (durable across app crashes).
 */
export function openDatabase(path: string, migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER): OpenedDatabase {
  const sqlite = new Database(path);
  try {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');
    sqlite.pragma('synchronous = NORMAL');
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    return { db, sqlite, close: () => sqlite.close() };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}
