// PL-B4: five wrong passwords for a user name block sign-in for that name for 60 s (429 + Retry-After).
// Real Redis (index 15). Skipped unless DIVA_INTEGRATION=1.
import { randomUUID } from 'node:crypto';
import { getRedis } from '@diva/platform';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIdentityApp } from '../src/app';
import { redisLoginAttempts } from '../src/attempts';
import { hashPassword } from '../src/passwords';
import type { User } from '../src/users';

const SECRET = 'test-secret-for-unit-tests-only-0123456789';

describe.skipIf(process.env.DIVA_INTEGRATION !== '1')('sign-in limit', () => {
  let passwordHash = '';
  const findUser = async (username: string): Promise<User> => ({
    id: username,
    username,
    passwordHash,
    name: 'Sample User',
    role: 'STATE_OFFICER',
    district: null,
    centreId: null,
  });
  const appWith = (limit?: { failures: number; seconds: number }) =>
    createIdentityApp({ findUser, secret: SECRET, attempts: redisLoginAttempts(getRedis(), limit) });
  const login = (app: ReturnType<typeof appWith>, username: string, password: string) =>
    request(app).post('/auth/login').send({ username, password });
  const someone = () => `probe-${randomUUID()}`;

  beforeAll(async () => {
    process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/15';
    passwordHash = await hashPassword('test-demo');
  });

  afterAll(async () => {
    await getRedis().quit();
  });

  it('PL-B4: the sixth try after five wrong passwords answers 429, even with the right one', async () => {
    const app = appWith();
    const username = someone();
    for (let i = 0; i < 5; i++) expect((await login(app, username, 'wrong')).status).toBe(401);
    const sixth = await login(app, username, 'test-demo');
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('RATE_LIMITED');
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(55);
    expect(Number(sixth.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect((await login(app, someone(), 'test-demo')).status).toBe(200); // other names are not affected
  }, 30_000);

  it('PL-B4: a right password starts the count again', async () => {
    const app = appWith();
    const username = someone();
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) expect((await login(app, username, 'wrong')).status).toBe(401);
      expect((await login(app, username, 'test-demo')).status).toBe(200);
    }
  }, 30_000);

  it('PL-B4: many guesses sent at once do not slip past the limit', async () => {
    const app = appWith();
    const username = someone();
    const statuses = (await Promise.all(Array.from({ length: 20 }, () => login(app, username, 'wrong')))).map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(15);
  }, 30_000);

  it('PL-B4: the block ends by itself, and tries made during it do not extend it', async () => {
    const app = appWith({ failures: 2, seconds: 1 });
    const username = someone();
    await login(app, username, 'wrong');
    await login(app, username, 'wrong');
    expect((await login(app, username, 'test-demo')).status).toBe(429);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await login(app, username, 'wrong')).status).toBe(429);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect((await login(app, username, 'test-demo')).status).toBe(200);
  }, 30_000);
});
