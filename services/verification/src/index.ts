// The verification service: public and partner verify, the event consumer and the partner webhook worker.
// It depends on its own database and Redis only, never on another service.
import { PORTS } from '@diva/contracts';
import { consume, createDb, getRedis, log } from '@diva/platform';
import { createVerificationApp } from './app';
import { migrate } from './db/migrate';
import { loadIssuerPublicKey } from './domain/credential';
import { bucketConfigFromEnv, createRedisRateLimiter } from './domain/token-bucket';
import { verificationHandlers } from './projection';
import { startWebhookWorker } from './webhooks/outgoing';

const logger = log('verification');

async function main() {
  const publicKey = await loadIssuerPublicKey();
  const { db, pool } = createDb('verification');
  await migrate(pool);
  const consumer = consume({ db, service: 'verification', handlers: verificationHandlers });
  const webhooks = startWebhookWorker({ db });
  const app = createVerificationApp({ db, publicKey, limiter: createRedisRateLimiter(getRedis(), bucketConfigFromEnv()) });
  const port = Number(process.env.PORT || PORTS.verification);
  const server = app.listen(port, () => logger.info('listening', { port }));

  const shutdown = async () => {
    server.close();
    await Promise.allSettled([consumer.stop(), webhooks.stop()]);
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

main().catch((err) => {
  logger.error('could not start', { error: err });
  process.exit(1);
});
