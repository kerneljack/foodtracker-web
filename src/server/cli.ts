// Admin CLI. There is no sign-up page: accounts exist only because someone with shell access ran
// `user add`. Run inside the container:  docker compose exec app node src/server/cli.ts user add alice
import { randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { encodeIsoDate } from '../domain/index.ts';
import { argon2Hasher, type PasswordHasher } from './auth/password.ts';
import { resolveDataDir } from './config.ts';
import { createDataAccess, type DataAccess } from './data/index.ts';
import { openDatabase } from './db.ts';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

export interface CliDeps {
  data: DataAccess;
  hasher: PasswordHasher;
  generatePassword: () => string;
  now: () => number;
}

/** Lowercase letters, digits, dot, underscore, hyphen; starts with a letter or digit; 1-32 characters. */
const USERNAME = /^[a-z0-9][a-z0-9._-]{0,31}$/;

// No 0/O/1/l/I: the password is read off a screen and typed on a phone.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const TEMP_PASSWORD_LENGTH = 20; // ~117 bits

export function generateTemporaryPassword(): string {
  return Array.from({ length: TEMP_PASSWORD_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

const USAGE = `Usage: node src/server/cli.ts user <command>

  user add <username>               create an account and print a temporary password
  user reset-password <username>    set a new temporary password and sign the user out everywhere
  user list                         list accounts
  user remove <username> --yes      permanently delete an account and ALL of its data

Usernames: lowercase letters, digits, "." "_" "-"; up to 32 characters.`;

/** Returns the process exit code: 0 success, 1 the request failed, 2 bad usage. */
export async function runCli(args: string[], io: CliIo, deps: CliDeps): Promise<number> {
  const [group, command, ...rest] = args;
  if (group !== 'user' || !command) {
    io.err(USAGE);
    return 2;
  }
  const flags = rest.filter((a) => a.startsWith('--'));
  const positional = rest.filter((a) => !a.startsWith('--'));
  const { data, hasher } = deps;

  const requireUsername = (): string | null => {
    const raw = positional[0];
    if (positional.length !== 1 || raw === undefined) {
      io.err(`"user ${command}" needs exactly one username.\n\n${USAGE}`);
      return null;
    }
    const username = raw.toLowerCase();
    if (!USERNAME.test(username)) {
      io.err(`"${raw}" is not a valid username. Use lowercase letters, digits, ".", "_" or "-", up to 32 characters, starting with a letter or digit.`);
      return null;
    }
    return username;
  };

  switch (command) {
    case 'add': {
      const username = requireUsername();
      if (username === null) return 2;
      if (data.users.findByUsername(username)) {
        io.err(`A user named "${username}" already exists.`);
        return 1;
      }
      const password = deps.generatePassword();
      data.users.create({ username, passwordHash: await hasher.hash(password) });
      io.out(`Created user "${username}" with the four default meal categories.`);
      io.out(`Temporary password (shown once, not stored anywhere): ${password}`);
      io.out('Give it to them and ask them to change it under Settings after signing in.');
      return 0;
    }

    case 'reset-password': {
      const username = requireUsername();
      if (username === null) return 2;
      const user = data.users.findByUsername(username);
      if (!user) {
        io.err(`No user named "${username}".`);
        return 1;
      }
      const password = deps.generatePassword();
      const newHash = await hasher.hash(password);
      // The new hash and signing out every session in ONE transaction: a login being verified at this moment then cannot slip a
      // session in between the two (the server re-checks the hash inside its own transaction before creating a session).
      const signedOut = data.atomically(() => {
        data.users.updatePasswordHash(user.id, newHash);
        return data.sessions.deleteAllForUser(user.id);
      });
      io.out(`Password reset for "${username}"; signed out of ${signedOut} session(s).`);
      io.out(`Temporary password (shown once, not stored anywhere): ${password}`);
      return 0;
    }

    case 'list': {
      if (positional.length > 0) {
        io.err(USAGE);
        return 2;
      }
      const users = data.users.list();
      if (users.length === 0) io.out('No users yet. Create one with: user add <username>');
      for (const user of users) io.out(`${user.username}\tcreated ${encodeIsoDate(user.createdAt)}\t${data.sessions.countForUser(user.id)} active session(s)`);
      return 0;
    }

    case 'remove': {
      const username = requireUsername();
      if (username === null) return 2;
      const user = data.users.findByUsername(username);
      if (!user) {
        io.err(`No user named "${username}".`);
        return 1;
      }
      if (!flags.includes('--yes')) {
        const foods = data.foods.listAll(user.id).length;
        const recipes = data.recipes.listAll(user.id).length;
        const entries = data.entries.listAll(user.id).length;
        io.err(`This permanently deletes "${username}" and ${foods} food(s), ${recipes} recipe(s) and ${entries} diary entr${entries === 1 ? 'y' : 'ies'}. It cannot be undone.`);
        io.err(`Run again with --yes to confirm:  user remove ${username} --yes`);
        return 1;
      }
      data.users.remove(user.id);
      io.out(`Removed "${username}" and all of their data.`);
      return 0;
    }

    default:
      io.err(`Unknown command "user ${command}".\n\n${USAGE}`);
      return 2;
  }
}

if (import.meta.main) {
  process.umask(0o077); // anything this creates (e.g. the database on first use) is owner-only
  const dataDir = resolveDataDir(process.env);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const database = openDatabase(resolve(dataDir, 'foodtracker.db'));
  try {
    process.exitCode = await runCli(
      process.argv.slice(2),
      { out: (line) => console.log(line), err: (line) => console.error(line) },
      { data: createDataAccess(database.db), hasher: argon2Hasher, generatePassword: generateTemporaryPassword, now: Date.now },
    );
  } finally {
    database.close();
  }
}
