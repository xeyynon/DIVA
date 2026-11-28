// The issuance service: HTTP API, event consumer, outbox relay and (unless DELIVERY_WORKER=off) delivery worker.
import { PORTS } from '@diva/contracts';
import { consume, log, startRelay } from '@diva/platform';
import { createIssuanceApp } from './app';
import { loadIssuerKey, publicJwkOf } from './domain/credential';
import { issuanceHandlers } from './handlers';
import { issuerNameFromEnv, openDatabase, startDeliveryFromEnv, webUrlFromEnv } from './runtime';

const logger = log('issuance');

async function main() {
  const issuer = await loadIssuerKey();
  const { db, pool } = await openDatabase();
  const relay = startRelay({ db, service: 'issuance' });
  const consumer = consume({ db, service: 'issuance', handlers: issuanceHandlers({ issuer }) });
  const delivery = process.env.DELIVERY_WORKER === 'off' ? undefined : startDeliveryFromEnv(db);
  const app = createIssuanceApp({
    db,
    issuer,
    publicJwk: publicJwkOf(process.env.ISSUER_PRIVATE_JWK!),
    webUrl: webUrlFromEnv(),
    issuerName: issuerNameFromEnv(),
  });
  const port = Number(process.env.PORT || PORTS.issuance);
  const server = app.listen(port, () => logger.info('listening', { port }));

  const shutdown = async () => {
    server.close();
    await Promise.allSettled([consumer.stop(), delivery?.stop(), relay.stop()]);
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
