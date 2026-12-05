// The server the Playwright tests run against: the REAL app (real Argon2, real SQLite file in a temp
// directory, real security headers) serving the BUILT client from dist/client, exactly as in
// production, only over plain HTTP on localhost. Not the Vite dev server (a security review's point:
// the strict CSP only applies to what Hono serves, so that is what must be tested).
//
// Run by playwright.config.ts (`pnpm test:e2e` builds first). One pair of users per project, so the
// phone and laptop runs never sign each other out.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.ts';
import { argon2Hasher } from '../../src/server/auth/password.ts';
import { loadConfig } from '../../src/server/config.ts';
import { createDataAccess } from '../../src/server/data/index.ts';
import { openDatabase } from '../../src/server/db.ts';
import { startServer } from '../../src/server/server.ts';
import { DEMO_USER, E2E_PASSWORD, E2E_PORT, E2E_USERS } from './users.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'foodtracker-e2e-'));
const config = loadConfig({ DATA_DIR: dataDir, PORT: String(E2E_PORT) });
const database = openDatabase(config.dbPath);
const data = createDataAccess(database.db);

const passwordHash = await argon2Hasher.hash(E2E_PASSWORD);
for (const username of [...E2E_USERS, DEMO_USER]) data.users.create({ username, passwordHash });

const app = createApp({ config, data, staticDir: join(import.meta.dirname, '..', '..', 'dist', 'client') });
const running = await startServer(app, config);
console.log(`e2e server on http://127.0.0.1:${running.port}`);

const stop = () => void running.close().then(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
