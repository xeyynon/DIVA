// npm run requeue-webhooks -w @diva/verification [-- <partnerId>] : retries notices that were given up (FAILED).
import { createDb } from '@diva/platform';
import { requeueFailedWebhooks } from '../src/webhooks/outgoing';

const { db, pool } = createDb('verification');
console.log(`re-queued ${await requeueFailedWebhooks(db, process.argv[2])} webhook(s)`);
await pool.end();
