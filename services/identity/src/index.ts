import { PORTS } from '@diva/contracts';
import { getRedis, log } from '@diva/platform';
import { createIdentityApp } from './app';
import { redisLoginAttempts } from './attempts';
import { openUsers } from './users';

const secret = process.env.JWT_SECRET ?? '';
if (secret.length < 32) {
  log('identity').error('JWT_SECRET is not set (at least 32 characters). Copy .env.example to .env.');
  process.exit(1);
}

const users = openUsers();
await users.migrate();
// Demo accounts exist from the first start, so a fresh clone can sign in. SEED_DEMO=false turns it off.
if (process.env.SEED_DEMO !== 'false') await users.seed();

const attempts = redisLoginAttempts(getRedis());

createIdentityApp({ findUser: users.find, secret, attempts }).listen(PORTS.identity, () => {
  log('identity').info('listening', { port: PORTS.identity });
});
