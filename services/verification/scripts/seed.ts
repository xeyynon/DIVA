// npm run seed -w @diva/verification : creates the two demo partners (test keys).
import { createDb } from '@diva/platform';
import { migrate } from '../src/db/migrate';
import { seedDemoPartners } from '../src/seed';

const { db, pool } = createDb('verification');
await migrate(pool);
await seedDemoPartners(db, process.env.PARTNER_HOOKS_URL || process.env.SIMULATORS_URL || 'http://localhost:4090');
console.log('demo partners ready: test-partner-a, test-partner-b');
await pool.end();
