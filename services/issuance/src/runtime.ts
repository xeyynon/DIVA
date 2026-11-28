// Shared start-up for the API process (index.ts) and a worker-only process (worker.ts).
import { createDb } from '@diva/platform';
import { migrate } from './db/migrate';
import { startDeliveryWorker, type DeliveryWorkerOptions } from './delivery/queue';
import { createHttpSender } from './delivery/providers';
import { DEFAULT_ISSUER_NAME } from './holder';

export function webUrlFromEnv(): string {
  return process.env.PUBLIC_WEB_URL || 'http://localhost:5173';
}

/** Shown on the holder's page and PDF. Unset or empty: the sample issuer name. */
export function issuerNameFromEnv(): string {
  return process.env.ISSUER_NAME?.trim() || DEFAULT_ISSUER_NAME;
}

export async function openDatabase() {
  const opened = createDb('issuance');
  await migrate(opened.pool);
  return opened;
}

const optionalNumber = (name: string): number | undefined => {
  const value = Number(process.env[name]);
  return process.env[name] && value > 0 ? value : undefined;
};

/** Env overrides exist so tests and demos can shorten the timings. */
export function startDeliveryFromEnv(db: DeliveryWorkerOptions['db']) {
  const overrides = {
    maxAttempts: optionalNumber('DELIVERY_ATTEMPTS'),
    baseDelayMs: optionalNumber('DELIVERY_BASE_DELAY_MS'),
    concurrency: optionalNumber('DELIVERY_CONCURRENCY'),
    lockMs: optionalNumber('DELIVERY_LOCK_MS'),
    sweepMs: optionalNumber('DELIVERY_SWEEP_MS'),
  };
  const set = Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined));
  return startDeliveryWorker({
    db,
    send: createHttpSender(undefined, optionalNumber('DELIVERY_TIMEOUT_MS')),
    webUrl: webUrlFromEnv(),
    ...set,
  });
}
