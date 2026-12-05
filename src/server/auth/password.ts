// Password hashing: Argon2id via Node's built-in crypto.argon2 (no package). Hashes are stored in
// the standard PHC string format, which carries its own parameters, so the cost can be raised later
// and old hashes still verify (and are re-hashed on the next successful login).
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

// Stronger than OWASP's minimum (19 MiB / 2 passes): ~260 ms on a 4-core aarch64 machine.
export const CURRENT_PARAMS = { memory: 65536, passes: 3, parallelism: 1, tagLength: 32 } as const;

// Bounds applied to parameters read back from a stored hash, so a corrupt row cannot make a login
// allocate gigabytes.
const MAX_MEMORY_KIB = 262_144;
const MAX_PASSES = 10;
const MAX_PARALLELISM = 4;
const SALT_BYTES = 16;

/**
 * NFKC so the same password typed on an iPhone keyboard and an Android one (which may compose
 * characters differently) is the same password. Applied on BOTH hashing and verifying.
 */
function prepare(password: string): Buffer {
  return Buffer.from(password.normalize('NFKC'), 'utf8');
}

function derive(message: Buffer, salt: Buffer, memory: number, passes: number, parallelism: number, tagLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', { message, nonce: salt, memory, passes, parallelism, tagLength }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** Each hash needs 64 MiB, so only a few may run at once; the rest wait their turn. */
class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}
const hashing = new Semaphore(3);

const b64 = (buffer: Buffer) => buffer.toString('base64').replace(/=+$/, '');
const fromB64 = (text: string) => Buffer.from(text, 'base64');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const { memory, passes, parallelism, tagLength } = CURRENT_PARAMS;
  const tag = await hashing.run(() => derive(prepare(password), salt, memory, passes, parallelism, tagLength));
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${b64(salt)}$${b64(tag)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

interface ParsedHash {
  memory: number;
  passes: number;
  parallelism: number;
  salt: Buffer;
  tag: Buffer;
}

function parse(phc: string): ParsedHash | null {
  const m = PHC.exec(phc);
  if (!m) return null;
  const memory = Number(m[1]);
  const passes = Number(m[2]);
  const parallelism = Number(m[3]);
  const salt = fromB64(m[4]!);
  const tag = fromB64(m[5]!);
  if (memory < 8 * parallelism || memory > MAX_MEMORY_KIB || passes < 1 || passes > MAX_PASSES || parallelism < 1 || parallelism > MAX_PARALLELISM) return null;
  if (salt.length < 8 || tag.length < 16 || tag.length > 64) return null;
  return { memory, passes, parallelism, salt, tag };
}

/** True only for a correct password. A malformed stored hash is simply "not a match", never a throw. */
export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  const parsed = parse(phc);
  if (!parsed) return false;
  const tag = await hashing.run(() => derive(prepare(password), parsed.salt, parsed.memory, parsed.passes, parsed.parallelism, parsed.tag.length));
  return tag.length === parsed.tag.length && timingSafeEqual(tag, parsed.tag);
}

/** True if the stored hash was made with weaker parameters than we use now. */
export function needsRehash(phc: string): boolean {
  const parsed = parse(phc);
  if (!parsed) return true;
  return parsed.memory < CURRENT_PARAMS.memory || parsed.passes < CURRENT_PARAMS.passes || parsed.tag.length < CURRENT_PARAMS.tagLength;
}

/**
 * A hash nobody knows the password for, used so that a login for an UNKNOWN username costs the same
 * time as one for a real user (otherwise response time reveals which usernames exist).
 */
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(24).toString('base64'));
  return dummy;
}

/** The pieces the app needs, injectable so tests can count calls and run fast. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, phc: string): Promise<boolean>;
  needsRehash(phc: string): boolean;
  dummy(): Promise<string>;
}

export const argon2Hasher: PasswordHasher = {
  hash: hashPassword,
  verify: verifyPassword,
  needsRehash,
  dummy: dummyHash,
};
