// Server-side sessions. Account-level (keyed by the token HASH, not by a user id), so like `users`
// these methods are exempt from the userId-first rule. The random token lives only in the browser's
// cookie; the database holds its SHA-256, so a leaked database file is not a set of live logins.
import { and, desc, eq, inArray, lt, ne } from 'drizzle-orm';
import type { Db } from '../db.ts';
import * as t from '../schema.ts';

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

export function sessionsData(db: Db) {
  return {
    create(session: SessionRecord): void {
      db.insert(t.sessions).values(session).run();
    },

    /** The session if it exists and has not expired at `now`; otherwise null (expired rows are removed). */
    findValid(tokenHash: string, now: number): SessionRecord | null {
      const row = db.select().from(t.sessions).where(eq(t.sessions.tokenHash, tokenHash)).get();
      if (!row) return null;
      if (row.expiresAt <= now) {
        db.delete(t.sessions).where(eq(t.sessions.tokenHash, tokenHash)).run();
        return null;
      }
      return row;
    },

    /** Sliding expiry: record use and push the expiry out. */
    touch(tokenHash: string, now: number, expiresAt: number): void {
      db.update(t.sessions).set({ lastUsedAt: now, expiresAt }).where(eq(t.sessions.tokenHash, tokenHash)).run();
    },

    delete(tokenHash: string): void {
      db.delete(t.sessions).where(eq(t.sessions.tokenHash, tokenHash)).run();
    },

    /** Log a user out everywhere (password reset, account removal). */
    deleteAllForUser(userId: string): number {
      return db.delete(t.sessions).where(eq(t.sessions.userId, userId)).run().changes;
    },

    /** Log a user out everywhere EXCEPT the session making the request (password change). */
    deleteOthersForUser(userId: string, keepTokenHash: string): number {
      return db.delete(t.sessions).where(and(eq(t.sessions.userId, userId), ne(t.sessions.tokenHash, keepTokenHash))).run().changes;
    },

    /** Deletes the user's least recently used sessions beyond the newest `keep`. */
    trimForUser(userId: string, keep: number): number {
      const stale = db
        .select({ tokenHash: t.sessions.tokenHash })
        .from(t.sessions)
        .where(eq(t.sessions.userId, userId))
        .orderBy(desc(t.sessions.lastUsedAt), desc(t.sessions.createdAt))
        .all()
        .slice(keep);
      if (stale.length === 0) return 0;
      return db.delete(t.sessions).where(and(eq(t.sessions.userId, userId), inArray(t.sessions.tokenHash, stale.map((s) => s.tokenHash)))).run().changes;
    },

    purgeExpired(now: number): number {
      return db.delete(t.sessions).where(lt(t.sessions.expiresAt, now + 1)).run().changes;
    },

    countForUser(userId: string): number {
      return db.select().from(t.sessions).where(eq(t.sessions.userId, userId)).all().length;
    },
  };
}
