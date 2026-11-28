// A value the caller sent and Postgres cannot take is the caller's mistake (422), not an outage (503).
// Real drizzle on a stand-in client; integration.test.ts repeats it with a real NUL against Postgres.
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { captureLogs, failingDb, holders } from './testing/failing-db';

function appFailingWith(code: string) {
  const app = createApp('workflow');
  app.get('/batches/:id', async () => {
    await failingDb(code, 'refused').select().from(holders);
  });
  app.get('/plain/:id', async () => {
    // A query made without drizzle carries the code on the error itself.
    throw Object.assign(new Error('refused'), { code });
  });
  return app;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('bad input refused by the database', () => {
  it.each([
    ['22021', 'a byte the database cannot store, such as NUL'],
    ['22P05', 'a NUL inside JSON'],
    ['22P02', 'text that is not the expected type'],
    ['22001', 'a value that is too long'],
  ])('PL-B2: Postgres code %s (%s) answers 422', async (code) => {
    const output = captureLogs();
    for (const path of ['/batches/%00', '/plain/%00']) {
      const res = await request(appFailingWith(code)).get(path);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    }
    // Still visible to whoever runs the service, in case the fault is in a query of ours.
    expect(output()).toContain(`"code":"${code}"`);
  });

  it('PL-B2: a database fault that is not bad input still answers 503', async () => {
    captureLogs();
    for (const code of ['57P01', '23505', '42P01']) {
      expect((await request(appFailingWith(code)).get('/batches/x')).status).toBe(503);
    }
  });
});
