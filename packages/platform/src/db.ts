import './env';
import type { DB_SCHEMAS } from '@diva/contracts';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { log } from './log';

export type DbSchema = keyof typeof DB_SCHEMAS;
export type Db = NodePgDatabase<Record<string, never>>;
/** The transaction handle drizzle passes to db.transaction(). writeEvent and event handlers take this. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Pools created in this process; /health pings them. */
export const pools = new Set<pg.Pool>();

/**
 * Connection settings for one service: host, port and database come from DATABASE_URL;
 * the user is always the service's own role (svc_<schema>), never the one in the URL.
 */
export function dbConfig(schema: DbSchema, env: NodeJS.ProcessEnv = process.env): pg.PoolConfig {
  const url = new URL(env.DATABASE_URL || 'postgres://localhost:5432/diva');
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)) || 'diva',
    user: `svc_${schema}`,
    // The default matches docker-compose.yml: sample passwords for local runs only.
    password: env[`${schema.toUpperCase()}_DB_PASSWORD`] || `test-${schema}-db`,
    options: `-c search_path=${schema}`,
    connectionTimeoutMillis: 5000,
  };
}

export function createDb(schema: DbSchema): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool(dbConfig(schema));
  // Without a listener, an idle connection dropped by a Postgres restart would crash the process.
  pool.on('error', (err) => log(schema).warn('postgres connection lost', { error: err.message }));
  pools.add(pool);
  const end = pool.end.bind(pool);
  pool.end = (() => {
    pools.delete(pool);
    return end();
  }) as typeof pool.end;
  return { db: drizzle(pool) as Db, pool };
}
