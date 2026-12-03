// Shared setup for the data-layer / API integration tests: a REAL SQLite file in a temp directory
// (so WAL, foreign keys and the migrations are exercised for real), a controllable clock, and
// small builders.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDataAccess, type Clock } from '../../src/server/data/index.ts';
import { openDatabase } from '../../src/server/db.ts';

export const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

export interface TestClock extends Clock {
  set(ms: number): void;
  advance(ms: number): void;
}

export function makeClock(start = T0): TestClock {
  let current = start;
  return {
    now: () => current,
    newId: () => randomUUID(),
    set: (ms) => {
      current = ms;
    },
    advance: (ms) => {
      current += ms;
    },
  };
}

export function createTestDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'foodtracker-test-'));
  const path = join(dir, 'test.db');
  const opened = openDatabase(path);
  const clock = makeClock();
  const data = createDataAccess(opened.db, clock);
  return {
    ...opened,
    data,
    clock,
    path,
    dir,
    cleanup() {
      try {
        opened.close();
      } catch {
        // already closed by the test
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type TestDatabase = ReturnType<typeof createTestDatabase>;

let counter = 0;
/** A fresh user with the four default categories. */
export function newUser(td: TestDatabase, name = `user${++counter}`) {
  return td.data.users.create({ username: name, passwordHash: 'hash-not-used-here' });
}

export const macros = (carbs = 10, fat = 5, protein = 8, fiber = 2) => ({
  carbsPer100g: carbs,
  fatPer100g: fat,
  proteinPer100g: protein,
  fiberPer100g: fiber,
});
