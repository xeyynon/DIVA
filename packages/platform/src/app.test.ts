import { SignJWT } from 'jose';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from './app';
import { requireAuth } from './auth';
import { HttpError } from './errors';

const SECRET = 'test-secret-for-unit-tests-only-0123456789';

function token(claims: Record<string, unknown>, { secret = SECRET, expires = '5m' } = {}) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime(expires)
    .sign(new TextEncoder().encode(secret));
}

const officer = { sub: 'u1', name: 'Test Officer', role: 'DISTRICT_OFFICER', district: 'North' };

const app = createApp('batch');
// Routes added after createApp(), as the services do it.
app.post('/echo', (req, res) => {
  res.json({ body: req.body, correlationId: req.correlationId });
});
app.get('/conflict', async () => {
  throw new HttpError(409, 'CONFLICT', 'Already decided', { batchId: 'b1' });
});
app.get('/zod', () => {
  z.object({ n: z.number() }).parse({ n: 'x' });
});
app.get('/crash', async () => {
  throw new Error('test-internal-detail');
});
app.get('/state', requireAuth('STATE_OFFICER'), (_req, res) => {
  res.json({});
});
app.get('/me', requireAuth(), (req, res) => {
  res.json(req.user);
});

beforeAll(() => {
  process.env.JWT_SECRET = SECRET;
});

describe('createApp', () => {
  it('answers /health in the contract shape', async () => {
    const res = await request(app).get('/health');
    expect(res.body).toEqual({ status: 'ok', service: 'batch', db: 'ok', redis: 'ok' });
  });

  it('keeps a given correlation id, and makes one when missing or unsafe', async () => {
    const kept = await request(app).post('/echo').set('x-correlation-id', 'abc-123').send({ a: 1 });
    expect(kept.body).toEqual({ body: { a: 1 }, correlationId: 'abc-123' });
    expect(kept.headers['x-correlation-id']).toBe('abc-123');
    const made = await request(app).post('/echo').set('x-correlation-id', 'has spaces').send({});
    expect(made.body.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    ['/conflict', 409, 'CONFLICT'],
    ['/zod', 422, 'VALIDATION_FAILED'],
    ['/no-such-route', 404, 'NOT_FOUND'],
  ])('answers %s with the contract error shape', async (path, status, code) => {
    const res = await request(app).get(path);
    expect(res.status).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect(typeof res.body.error.message).toBe('string');
  });

  it('rejects malformed JSON as a validation error', async () => {
    const res = await request(app).post('/echo').set('content-type', 'application/json').send('{oops');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('does not leak the message of an unexpected error', async () => {
    const res = await request(app).get('/crash');
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain('test-internal-detail');
  });
});

describe('requireAuth', () => {
  it('401 without a token, with a wrong signature, or when expired', async () => {
    const wrong = await token(officer, { secret: 'another-test-secret-0123456789-abcdef' });
    const expired = await token(officer, { expires: '-1m' });
    for (const bearer of [undefined, wrong, expired, 'not-a-token']) {
      const req = request(app).get('/me');
      const res = bearer ? await req.set('authorization', `Bearer ${bearer}`) : await req;
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    }
  });

  it('401 for a signed token whose role is not in the contract', async () => {
    const res = await request(app).get('/me').set('authorization', `Bearer ${await token({ ...officer, role: 'ADMIN' })}`);
    expect(res.status).toBe(401);
  });

  it('403 for the wrong role', async () => {
    const res = await request(app).get('/state').set('authorization', `Bearer ${await token(officer)}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('sets req.user for any signed-in user', async () => {
    const res = await request(app).get('/me').set('authorization', `Bearer ${await token(officer)}`);
    expect(res.body).toEqual(officer);
  });
});
