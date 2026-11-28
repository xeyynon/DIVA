// Workflow service entry point: migrate, serve, publish the outbox, consume submitted batches.
import { PORTS } from '@diva/contracts';
import { consume, createDb, getRedis, log, startRelay } from '@diva/platform';
import { createWorkflowApp } from './app';
import { batchHandlers } from './consumers';
import { migrateWorkflow } from './db/migrate';

const logger = log('workflow');
const connection = createDb('workflow');
await migrateWorkflow(connection);

const { db, pool } = connection;
const app = createWorkflowApp(db);
getRedis(); // connect now, so /health reports Redis from the first request
const relay = startRelay({ db, service: 'workflow' });
const consumer = consume({ db, service: 'workflow', handlers: batchHandlers });

// PORT lets a developer's copy run beside the full stack, which owns the contract's ports.
const port = Number(process.env.PORT) || PORTS.workflow;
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
