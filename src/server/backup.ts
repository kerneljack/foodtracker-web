// Online backup of the SQLite database, for use while the app is running (a plain file copy of a
// live WAL database can be inconsistent). Run inside the container:
//   docker compose exec -T app node src/server/backup.ts /data/backups/foodtracker-<date>.db
// (scripts/backup.sh wraps this and copies the result off the volume.)
//
// It uses SQLite's backup API, checks the copy (integrity and foreign keys), turns it into a single
// self-contained file (no -wal/-shm beside it), and never overwrites an existing file.
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { resolveDataDir } from './config.ts';

export interface BackupResult {
  path: string;
  bytes: number;
}

export async function backupDatabase(sourcePath: string, destPath: string): Promise<BackupResult> {
  const dest = resolve(destPath);
  if (existsSync(dest)) throw new Error(`${dest} already exists; refusing to overwrite it.`);
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });

  try {
    const source = new Database(sourcePath, { fileMustExist: true });
    try {
      source.pragma('busy_timeout = 5000');
      await source.backup(dest);
    } finally {
      source.close();
    }

    // A backup that cannot be trusted is worse than none: check the copy before reporting success.
    const copy = new Database(dest, { fileMustExist: true });
    try {
      const integrity = copy.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new Error(`The backup failed its integrity check: ${String(integrity)}`);
      const broken = copy.pragma('foreign_key_check') as unknown[];
      if (broken.length > 0) throw new Error(`The backup has ${broken.length} broken foreign key(s).`);
      copy.pragma('journal_mode = DELETE'); // one file, nothing beside it
    } finally {
      copy.close();
    }
    chmodSync(dest, 0o600);
    return { path: dest, bytes: statSync(dest).size };
  } catch (error) {
    rmSync(dest, { force: true });
    rmSync(`${dest}-wal`, { force: true });
    rmSync(`${dest}-shm`, { force: true });
    throw error;
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const destination = process.argv[2];
  if (!destination || process.argv.length > 3) {
    console.error('Usage: node src/server/backup.ts <destination-file>');
    process.exit(2);
  }
  try {
    const result = await backupDatabase(resolve(resolveDataDir(process.env), 'foodtracker.db'), destination);
    console.log(`Backup written: ${result.path} (${result.bytes} bytes), integrity ok.`);
  } catch (error) {
    console.error(`Backup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
