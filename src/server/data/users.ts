// Account-level operations (not user DATA, so these are the only methods that don't take a
// `userId` first). Password hashing and sessions are in src/server/auth/.
import { eq } from 'drizzle-orm';
import type { Db } from '../db.ts';
import * as t from '../schema.ts';
import { ensureDefaultCategories } from './categories.ts';
import { DataError, translateConstraintErrors } from './errors.ts';
import { systemClock, type Clock } from './executor.ts';

export interface UserRecord {
  id: string;
  username: string;
  passwordHash: string;
  createdAt: number;
}

export function usersData(db: Db, clock: Clock = systemClock) {
  return {
    /**
     * Creates the account AND its four default categories in one transaction, so a user can never
     * exist without categories (the Diary screens assume they are always there). The username is
     * stored lowercase; a duplicate (in any case) is a 'conflict'.
     */
    create(input: { username: string; passwordHash: string }): UserRecord {
      const username = input.username.toLowerCase();
      return translateConstraintErrors(() =>
        db.transaction((tx) => {
          const user: UserRecord = { id: clock.newId(), username, passwordHash: input.passwordHash, createdAt: clock.now() };
          tx.insert(t.users).values(user).run();
          ensureDefaultCategories(tx, user.id, clock);
          return user;
        }),
      );
    },

    findByUsername(username: string): UserRecord | null {
      return db.select().from(t.users).where(eq(t.users.username, username.toLowerCase())).get() ?? null;
    },

    get(id: string): UserRecord | null {
      return db.select().from(t.users).where(eq(t.users.id, id)).get() ?? null;
    },

    list(): UserRecord[] {
      return db.select().from(t.users).orderBy(t.users.username).all();
    },

    updatePasswordHash(id: string, passwordHash: string): boolean {
      return db.update(t.users).set({ passwordHash }).where(eq(t.users.id, id)).run().changes > 0;
    },

    /** Deletes the account and, by cascade, every row it owns (data and sessions). */
    remove(id: string): boolean {
      return db.delete(t.users).where(eq(t.users.id, id)).run().changes > 0;
    },
  };
}

export { DataError };
