import { fileURLToPath } from 'node:url';
import type { createDb } from '@diva/platform';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url));

/** Safe to run on every start, and by two instances at once. */
export async function migrateWorkflow({ db, pool }: ReturnType<typeof createDb>): Promise<void> {
  const lock = await pool.connect();
  try {
    await lock.query("SELECT pg_advisory_lock(hashtext('diva.migrate.workflow'))");
    await migrate(db, { migrationsFolder, migrationsSchema: 'workflow' });
  } finally {
    // Closing the connection releases the lock, whatever happened.
    lock.release(true);
  }
}
