// A query the database refuses must put nothing private in the logs (PL-B1). Real drizzle on a
// stand-in client, so no database is needed; integration.test.ts repeats it against Postgres.
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { log } from './log';
import { captureLogs, failingDb, holders } from './testing/failing-db';

const NAME = 'Probe Holder\n    at SecondLineOfTheName';
const PHONE = '+919800000123';
const TOKEN = 'test-private-token-0123456789abcdefghij';
const PRIVATE = ['Probe Holder', 'SecondLineOfTheName', PHONE, TOKEN];

const refusingDb = () =>
  failingDb('23505', 'duplicate key value violates unique constraint "holders_one"', `Key (phone)=(${PHONE}) already exists.`);
const insert = () => refusingDb().insert(holders).values({ name: NAME, phone: PHONE, token: TOKEN });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a refused query in the logs', () => {
  it('PL-B1: a failed insert logs no parameters', async () => {
    const app = createApp('issuance');
    app.post('/write', async () => {
      await insert();
    });
    const output = captureLogs();
    await request(app).post('/write').send({});
    const logged = output();
    for (const secret of PRIVATE) expect(logged).not.toContain(secret);
    // Still enough to find the fault: what failed, why (the Postgres code) and where in the code.
    const line = JSON.parse(logged.split('\n').find((l) => l.includes('request failed'))!);
    expect(line.error).toMatchObject({ code: '23505' });
    expect(line.error.name).toBeTruthy();
    expect(line.error.message).toContain('Failed query: insert into "holders"');
    expect(line.error.message).toContain('params: [removed]');
    expect(line.error.stack).toMatch(/^\s+at /);
  });

  it('PL-B1: an error message passed as plain text logs no parameters', async () => {
    const err = await insert().then(
      () => {
        throw new Error('the insert should fail');
      },
      (e: Error) => e,
    );
    expect(err.message).toContain(PHONE); // what drizzle hands to every catch block
    const output = captureLogs();
    log('workflow').warn('event not processed, will retry', { error: err.message });
    log('workflow').warn(`handler failed: ${err.message}`, { nested: { reason: `wrapped: ${err.message}` } });
    log('workflow').error('could not start', { error: new Error(`start: ${err.message}`) });
    for (const secret of PRIVATE) expect(output()).not.toContain(secret);
  });

  it('leaves other messages as they are', () => {
    const output = captureLogs();
    log('batch').info('request', { path: '/batches', note: 'params: none' });
    expect(output()).toContain('"note":"params: none"');
  });
});
