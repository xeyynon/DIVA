// A delivery-only process: run as many as needed next to the API. Events of delivery outcomes go through the
// outbox, which any instance's relay publishes; this process runs one too so it works on its own.
import { log, startRelay } from '@diva/platform';
import { openDatabase, startDeliveryFromEnv } from './runtime';

const logger = log('issuance');

async function main() {
  const { db, pool } = await openDatabase();
  const relay = startRelay({ db, service: 'issuance' });
  const delivery = startDeliveryFromEnv(db);
  logger.info('delivery worker started', { pid: process.pid });

  const shutdown = async () => {
    await Promise.allSettled([delivery.stop(), relay.stop()]);
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

main().catch((err) => {
  logger.error('delivery worker could not start', { error: err });
  process.exit(1);
});
