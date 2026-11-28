// Empties the demo data of the running compose stack and seeds it again, e.g. before recording.
//   npm run demo:reset                shows what would be deleted; changes nothing
//   npm run demo:reset -- --confirm   deletes it
// Deletes: every row of every table in the five service schemas of database `diva`, and Redis index 0
// (event streams, job queues, rate limits). The simulators forget what they received.
// Keeps: Postgres and Redis containers and volumes, tables and migration history, signing keys, .env,
// the development databases (diva_*), other Redis indexes, and number sequences, so a certificate
// number is never used twice.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SERVICES = ['identity', 'batch', 'workflow', 'issuance', 'verification', 'simulators'];
const TABLES = `schemaname IN ('identity', 'batch', 'workflow', 'issuance', 'verification')
  AND tablename NOT LIKE '\\_\\_drizzle%'`;

/** Runs `docker compose ...` and returns its output; throws if it fails. */
function compose(args, { input, show = false } = {}) {
  const result = spawnSync('docker', ['compose', ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
    stdio: show ? ['pipe', 'inherit', 'inherit'] : 'pipe',
  });
  if (result.status !== 0) {
    throw new Error(`docker compose ${args.join(' ')} failed: ${result.stderr || result.error?.message || ''}`);
  }
  return (result.stdout ?? '').trim();
}

const sql = (statements) =>
  compose(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'diva', '-v', 'ON_ERROR_STOP=1', '-qtA', '-F', ' ', '-f', '-'], {
    input: statements,
  });
const redis = (...args) => compose(['exec', '-T', 'redis', 'redis-cli', '-n', '0', ...args]);

const project = JSON.parse(compose(['config', '--format', 'json'])).name;
const counts = sql(`SELECT schemaname || '.' || tablename,
  (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text
  FROM pg_tables WHERE ${TABLES} ORDER BY 1;`);

console.log(`compose project: ${project}\nrows in database diva:\n${counts.replace(/^/gm, '  ')}`);
console.log(`keys in Redis index 0: ${redis('DBSIZE')}`);

if (!process.argv.includes('--confirm')) {
  console.log('\nNothing was changed. To delete all of the above: npm run demo:reset -- --confirm');
  process.exit(0);
}

console.log('\nstopping the services (Postgres, Redis and the web app keep running)...');
compose(['stop', ...SERVICES]);
try {
  // session_replication_role = replica lets TRUNCATE pass the append-only triggers, in this session only.
  sql(`SET session_replication_role = replica;
    DO $$
    DECLARE list text;
    BEGIN
      SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') INTO list FROM pg_tables WHERE ${TABLES};
      EXECUTE 'TRUNCATE ' || list;
    END
    $$;`);
  redis('FLUSHDB');
  console.log('data deleted');
} finally {
  console.log('starting the services...');
  compose(['start', '--wait', '--wait-timeout', '90', ...SERVICES]);
}

console.log('seeding...');
compose(['run', '--rm', '--no-deps', '-T', 'seed'], { show: true });
console.log('demo data reset: sign in again and upload the sample sheet.');
