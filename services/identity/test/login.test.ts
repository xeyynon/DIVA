import { createApp, requireAuth } from '@diva/platform';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createIdentityApp } from '../src/app';
import { DEMO_PASSWORD, DEMO_USERS } from '../src/demo-users';
import { hashPassword, verifyPassword } from '../src/passwords';
import { openUsers, type User } from '../src/users';

const SECRET = 'test-secret-for-unit-tests-only-0123456789';

/** A route of "another service" that trusts identity's token. */
function protectedApp() {
  const app = createApp('batch');
  app.get('/me', requireAuth('CENTRE'), (req, res) => {
    res.json(req.user);
  });
  return app;
}

beforeAll(() => {
  process.env.JWT_SECRET = SECRET;
});

describe('passwords', () => {
  it('accepts the right password only, and salts each hash', async () => {
    const a = await hashPassword('test-demo');
    const b = await hashPassword('test-demo');
    expect(a).not.toBe(b);
    expect(a).not.toContain('test-demo');
    expect(await verifyPassword('test-demo', a)).toBe(true);
    expect(await verifyPassword('test-demo ', a)).toBe(false);
    expect(await verifyPassword('test-demo', 'plain')).toBe(false);
  });
});

describe('POST /auth/login', () => {
  const rows = new Map<string, User>();
  const app = createIdentityApp({ findUser: async (name) => rows.get(name), secret: SECRET });

  beforeAll(async () => {
    rows.set('centre.north', {
      id: 'centre.north',
      username: 'centre.north',
      passwordHash: await hashPassword(DEMO_PASSWORD),
      name: 'Sample Centre North',
      role: 'CENTRE',
      district: 'North',
      centreId: 'C-NORTH-01',
    });
  });

  it('returns a token that requireAuth accepts, with the claims of the contract', async () => {
    const res = await request(app).post('/auth/login').send({ username: 'centre.north', password: DEMO_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({
      sub: 'centre.north',
      name: 'Sample Centre North',
      role: 'CENTRE',
      district: 'North',
      centreId: 'C-NORTH-01',
    });
    const me = await request(protectedApp()).get('/me').set('authorization', `Bearer ${res.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject(res.body.user);
  });

  it('answers a wrong password and an unknown user the same way', async () => {
    const wrong = await request(app).post('/auth/login').send({ username: 'centre.north', password: 'nope' });
    const unknown = await request(app).post('/auth/login').send({ username: 'nobody', password: DEMO_PASSWORD });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Wrong username or password' } });
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('422 when a field is missing', async () => {
    const res = await request(app).post('/auth/login').send({ username: 'centre.north' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe.skipIf(process.env.DIVA_INTEGRATION !== '1')('demo users in Postgres', () => {
  it('seeds every account once, however often it runs, and each can sign in', async () => {
    // Never the database .env points at: tests must not write into a running stack.
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/diva_platform';
    const users = openUsers();
    try {
      await users.migrate();
      await users.seed();
      await users.seed();
      const app = createIdentityApp({ findUser: users.find, secret: SECRET });
      for (const { username, role } of DEMO_USERS) {
        const res = await request(app).post('/auth/login').send({ username, password: DEMO_PASSWORD });
        expect(res.body.user).toMatchObject({ sub: username, role });
      }
      const count = await users.pool.query('SELECT count(*)::int AS n FROM identity.users WHERE username = ANY($1)', [
        DEMO_USERS.map((u) => u.username),
      ]);
      expect(count.rows[0].n).toBe(DEMO_USERS.length);
    } finally {
      await users.pool.end();
    }
  }, 30_000);
});
