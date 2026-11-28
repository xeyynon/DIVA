// npm run seed -w @diva/identity: adds the sample accounts. Safe to run again.
import { log } from '@diva/platform';
import { DEMO_USERS } from './demo-users';
import { openUsers } from './users';

const users = openUsers();
await users.migrate();
await users.seed();
log('identity').info('demo users ready', { count: DEMO_USERS.length });
await users.pool.end();
