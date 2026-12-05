import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDataAccess } from './data/index.ts';
import { openDatabase } from './db.ts';
import { startServer } from './server.ts';

const HOUR_MS = 60 * 60 * 1000;

async function main(): Promise<void> {
  const config = loadConfig(process.env);

  // The data directory holds every user's diary: owner-only. The umask makes the database and its
  // -wal / -shm files 0600 as well, so they stay private even if the directory's mode is loosened.
  process.umask(0o077);
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  chmodSync(config.dataDir, 0o700); // mkdir's mode does not tighten a directory that already exists (e.g. a Docker volume)
  const database = openDatabase(config.dbPath);
  const data = createDataAccess(database.db);
  // The built client sits next to src/ (pnpm build -> dist/client); absent in plain API development.
  const app = createApp({ config, data, staticDir: join(import.meta.dirname, '..', '..', 'dist', 'client') });

  data.sessions.purgeExpired(Date.now());
  const purge = setInterval(() => data.sessions.purgeExpired(Date.now()), HOUR_MS);
  purge.unref();

  const running = await startServer(app, config);
  const scheme = config.tls ? 'https' : 'http';
  console.log(`FoodTracker listening on ${scheme}://${config.host}:${running.port} (${config.production ? 'production' : 'development'})`);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received, shutting down.`);
    clearInterval(purge);
    await running.close();
    database.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  // A configuration mistake is the operator's to fix: print just the message, not a stack trace.
  if (error instanceof ConfigError) console.error(`Configuration error: ${error.message}`);
  else console.error(error);
  process.exit(1);
});
