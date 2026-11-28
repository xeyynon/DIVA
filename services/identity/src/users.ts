// Schema identity: one table of users.
import { ROLES } from '@diva/contracts';
import { createDb } from '@diva/platform';
import { eq } from 'drizzle-orm';
import { pgSchema, text } from 'drizzle-orm/pg-core';
import { DEMO_PASSWORD, DEMO_USERS } from './demo-users';
import { hashPassword } from './passwords';

export const users = pgSchema('identity').table('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name').notNull(),
  role: text('role', { enum: ROLES }).notNull(),
  district: text('district'),
  centreId: text('centre_id'),
});

export type User = typeof users.$inferSelect;

export function openUsers() {
  const { db, pool } = createDb('identity');
  return {
    pool,
    async migrate() {
      await pool.query(`CREATE TABLE IF NOT EXISTS identity.users (
        id text PRIMARY KEY,
        username text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        name text NOT NULL,
        role text NOT NULL,
        district text,
        centre_id text
      )`);
    },
    /** Adds the demo accounts that are missing. Safe to run again. */
    async seed() {
      for (const user of DEMO_USERS) {
        await db
          .insert(users)
          .values({ ...user, id: user.username, passwordHash: await hashPassword(DEMO_PASSWORD) })
          .onConflictDoNothing();
      }
    },
    async find(username: string): Promise<User | undefined> {
      const rows = await db.select().from(users).where(eq(users.username, username)).limit(1);
      return rows[0];
    },
  };
}
