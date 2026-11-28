// Batch service entry point: migrate, serve, publish the outbox, consume workflow decisions.
import { PORTS } from '@diva/contracts';
import { consume, createDb, getRedis, log, startRelay } from '@diva/platform';
import { createBatchApp } from './app';
import { workflowHandlers } from './consumers';
import { migrateBatch } from './db/migrate';

const logger = log('batch');
const connection = createDb('batch');
await migrateBatch(connection);

const { db, pool } = connection;
const app = createBatchApp(db);
getRedis(); // connect now, so /health reports Redis from the first request
const relay = startRelay({ db, service: 'batch' });
const consumer = consume({ db, service: 'batch', handlers: workflowHandlers });

// PORT lets a developer's copy run beside the full stack, which owns the contract's ports.
const port = Number(process.env.PORT) || PORTS.batch;
const server = app.listen(port, (error) => {
  if (error) {
    logger.error('cannot listen', { port, error });
    process.exit(1);
  }
  logger.info('listening', { port });
});

async function shutdown() {
  server.close();
  await Promise.all([relay.stop(), consumer.stop()]);
  await pool.end();
  await getRedis().quit();
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
