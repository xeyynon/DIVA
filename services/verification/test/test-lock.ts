import type pg from 'pg';

/** Held on its own connection for a whole test file; Postgres frees it if the process dies. */
export async function lockTestInfra(pool: pg.Pool): Promise<() => Promise<void>> {
  const client = await pool.connect();
  await client.query("SELECT pg_advisory_lock(hashtext('diva.issuance-verify.tests'))");
  return async () => {
    await client.query("SELECT pg_advisory_unlock(hashtext('diva.issuance-verify.tests'))");
    client.release();
  };
}
