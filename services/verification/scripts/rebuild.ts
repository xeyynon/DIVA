// npm run rebuild -w @diva/verification : replaces the read model with a replay of the issuance stream.
import { createDb, getRedis } from '@diva/platform';
import { migrate } from '../src/db/migrate';
import { rebuildReadModel } from '../src/rebuild';

const { db, pool } = createDb('verification');
await migrate(pool);
const result = await rebuildReadModel(db, getRedis());
console.log(`read model rebuilt: ${result.applied} events applied, ${result.invalid} unreadable`);
await pool.end();
getRedis().disconnect();
