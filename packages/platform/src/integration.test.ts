// Real Postgres + Redis (npm run dev:infra). Skipped unless DIVA_INTEGRATION=1.
// Always uses database diva_platform and Redis index 15, whatever .env says: these tests mark outbox
// rows published and emit junk events, which must never touch a running stack's data or consumers.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STREAMS } from '@diva/contracts';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { consume, DEAD_STREAM, type EventHandlers } from './consume';
import { createDb, type Db } from './db';
import { writeEvent } from './events';
import { correlation, log } from './log';
import { getRedis } from './redis';
import { publishBatch, startRelay } from './relay';
import { outbox } from './tables';
import { captureLogs } from './testing/failing-db';

const enabled = process.env.DIVA_INTEGRATION === '1';

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!enabled)('platform against real Postgres and Redis', () => {
  let producer: ReturnType<typeof createDb>;
  let consumer: ReturnType<typeof createDb>;
  const publish = (stream: string, json: string) => getRedis().xadd(stream, '*', 'envelope', json);
  const options = { retryMs: 200, claimIdleMs: 500, claimEveryMs: 200, blockMs: 100 };

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/diva_platform';
    process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/15';
    producer = createDb('batch');
    consumer = createDb('workflow');
    await consumer.pool.query('CREATE TABLE IF NOT EXISTS platform_it_effects (event_id uuid NOT NULL)');
    await drain();
  });

  afterAll(async () => {
    await producer?.pool.end();
    await consumer?.pool.end();
    await getRedis().quit();
  });

  const emit = (db: Db, correlationId: string = randomUUID()) =>
    db.transaction((tx) =>
      writeEvent(tx, {
        type: 'BatchSubmitted',
        aggregateId: randomUUID(),
        aggregateVersion: 1,
        correlationId,
        payload: {
          batchId: 'b-test',
          centreId: 'C-TEST',
          district: 'North',
          courseId: 'course-test',
          courseName: 'Sample course',
          ruleVersionId: 'rv-test',
          ruleVersion: 1,
          candidates: [],
          submittedBy: 'test-user',
        },
      }),
    );

  /** Publishes whatever earlier runs left unpublished. */
  async function drain() {
    while ((await publishBatch(producer.db, 'batch', publish)) > 0);
  }

  /** How often each event id appears in the batch stream. */
  async function inStream(ids: string[]) {
    const wanted = new Map(ids.map((id) => [id, 0]));
    for (const [, fields] of await getRedis().xrange(STREAMS.batch, '-', '+')) {
      const { event_id } = JSON.parse(fields[1]!);
      if (wanted.has(event_id)) wanted.set(event_id, wanted.get(event_id)! + 1);
    }
    return [...wanted.values()];
  }

  async function envelopeOf(id: string) {
    for (const [, fields] of await getRedis().xrange(STREAMS.batch, '-', '+')) {
      if (JSON.parse(fields[1]!).event_id === id) return fields[1]!;
    }
    throw new Error('not in the stream');
  }

  async function effects(id: string) {
    const res = await consumer.pool.query('SELECT count(*)::int AS n FROM platform_it_effects WHERE event_id = $1', [id]);
    return res.rows[0].n as number;
  }

  const record: EventHandlers = {
    BatchSubmitted: async (tx, e) => {
      await tx.execute(sql`INSERT INTO platform_it_effects (event_id) VALUES (${e.event_id})`);
    },
  };

  const pendingCount = async () => ((await getRedis().xpending(STREAMS.batch, 'workflow')) as [number])[0];

  it('keeps no outbox row when the surrounding transaction rolls back', async () => {
    let id = '';
    await expect(
      producer.db.transaction(async (tx) => {
        id = await writeEvent(tx, {
          type: 'BatchDistrictApproved',
          aggregateId: 'b-test',
          aggregateVersion: 1,
          correlationId: 'corr-test',
          payload: { batchId: 'b-test', approverIds: [] },
        });
        throw new Error('state change failed');
      }),
    ).rejects.toThrow('state change failed');
    expect(await producer.db.select().from(outbox).where(eq(outbox.eventId, id))).toHaveLength(0);
  });

  it('PL-B1: a write that Postgres refuses logs no parameters', async () => {
    const phone = '+919800000123';
    const row = {
      eventId: randomUUID(),
      type: 'ProbeOnly',
      aggregateId: 'b-test',
      aggregateVersion: 1,
      payload: { phone },
      correlationId: 'corr-test',
    };
    // The same primary key twice; the transaction rolls both back.
    const err: Error = await producer.db
      .transaction(async (tx) => {
        await tx.insert(outbox).values(row);
        await tx.insert(outbox).values(row);
      })
      .then(
        () => new Error('the second insert should fail'),
        (e: Error) => e,
      );
    expect(err.message).toContain(phone);
    const output = captureLogs();
    log('batch').error('request failed', { error: err });
    const logged = output();
    vi.restoreAllMocks();
    expect(logged).not.toContain(phone);
    expect(JSON.parse(logged).error.code).toBe('23505');
  });

  it('PL-B2: a NUL in a route parameter answers 422, not 503', async () => {
    const app = createApp('batch');
    app.get('/events/:aggregateId', async (req, res) => {
      res.json(await producer.db.select().from(outbox).where(eq(outbox.aggregateId, String(req.params.aggregateId))));
    });
    captureLogs();
    const refused = await request(app).get('/events/%00');
    const fine = await request(app).get('/events/no-such-batch');
    vi.restoreAllMocks();
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('VALIDATION_FAILED');
    expect(fine.status).toBe(200);
  });

  it('refuses a service access to another service schema', async () => {
    await expect(producer.pool.query('SELECT * FROM workflow.outbox')).rejects.toThrow('permission denied');
  });

  it('lets a service run Drizzle migrations that live in its own schema', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'diva-migrate-'));
    mkdirSync(join(folder, 'meta'));
    writeFileSync(
      join(folder, 'meta', '_journal.json'),
      JSON.stringify({ version: '7', dialect: 'postgresql', entries: [{ idx: 0, version: '7', when: 1, tag: '0000_it', breakpoints: true }] }),
    );
    writeFileSync(join(folder, '0000_it.sql'), 'CREATE TABLE IF NOT EXISTS batch.platform_it_migrated (a int);');
    const config = { migrationsFolder: folder, migrationsSchema: 'batch', migrationsTable: 'platform_it_migrations' };
    await migrate(producer.db, config);
    await migrate(producer.db, config); // every service start runs it again
    await expect(producer.pool.query('SELECT * FROM batch.platform_it_migrated')).resolves.toBeDefined();
  });

  it('publishes every row exactly once with two relays running at the same time', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 250; i++) ids.push(await emit(producer.db));
    const a = startRelay({ db: producer.db, service: 'batch', pollMs: 20 });
    const b = startRelay({ db: producer.db, service: 'batch', pollMs: 20 });
    await until(async () => (await inStream(ids)).every((n) => n > 0));
    await sleep(300);
    await Promise.all([a.stop(), b.stop()]);
    expect((await inStream(ids)).every((n) => n === 1)).toBe(true);
  }, 30_000);

  it('loses nothing when the relay dies in the middle of a batch', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push(await emit(producer.db));
    let sent = 0;
    await expect(
      publishBatch(producer.db, 'batch', async (stream, json) => {
        if (sent++ === 7) throw new Error('relay killed');
        await publish(stream, json);
      }),
    ).rejects.toThrow('relay killed');
    await drain();
    const counts = await inStream(ids);
    expect(counts.every((n) => n >= 1)).toBe(true); // the first 7 twice: consumers dedupe
    expect(counts.filter((n) => n === 2)).toHaveLength(7);
  });

  it('processes a duplicated event once', async () => {
    const id = await emit(producer.db);
    await drain();
    await publish(STREAMS.batch, await envelopeOf(id));
    const worker = consume({ db: consumer.db, service: 'workflow', handlers: record, ...options });
    await until(async () => (await effects(id)) > 0 && (await pendingCount()) === 0);
    await sleep(500);
    await worker.stop();
    expect(await inStream([id])).toEqual([2]);
    expect(await effects(id)).toBe(1);
  }, 30_000);

  it('retries a failed handler and keeps only the successful attempt', async () => {
    const id = await emit(producer.db);
    await drain();
    let attempts = 0;
    const worker = consume({
      db: consumer.db,
      service: 'workflow',
      ...options,
      handlers: {
        BatchSubmitted: async (tx, e) => {
          await record.BatchSubmitted!(tx, e);
          if (e.event_id === id && ++attempts < 3) throw new Error('prerequisite missing');
        },
      },
    });
    await until(async () => attempts >= 3 && (await pendingCount()) === 0);
    await worker.stop();
    expect(attempts).toBe(3);
    expect(await effects(id)).toBe(1);
  }, 30_000);

  it('reclaims an event that a crashed consumer read and never acked', async () => {
    // Finish everything older first, so the dead consumer gets exactly the new event.
    const first = consume({ db: consumer.db, service: 'workflow', handlers: record, ...options });
    await sleep(800);
    await first.stop();
    const id = await emit(producer.db);
    await drain();
    await getRedis().xreadgroup('GROUP', 'workflow', 'crashed-consumer', 'COUNT', 100, 'STREAMS', STREAMS.batch, '>');
    expect(await pendingCount()).toBeGreaterThan(0);
    expect(await effects(id)).toBe(0);
    const worker = consume({ db: consumer.db, service: 'workflow', handlers: record, ...options });
    await until(async () => (await effects(id)) === 1 && (await pendingCount()) === 0);
    await worker.stop();
  }, 30_000);

  it('moves an event that can never be valid to the dead-letter stream', async () => {
    const eventId = randomUUID();
    const worker = consume({ db: consumer.db, service: 'workflow', handlers: record, ...options });
    await publish(
      STREAMS.batch,
      JSON.stringify({
        event_id: eventId,
        type: 'BatchSubmitted',
        aggregate_id: 'b-test',
        aggregate_version: 1,
        occurred_at: new Date().toISOString(),
        correlation_id: 'corr-test',
        producer: 'batch',
        payload: { batchId: 5 },
      }),
    );
    await until(async () =>
      (await getRedis().xrange(DEAD_STREAM, '-', '+')).some(([, fields]) => fields.join(' ').includes(eventId)),
    );
    await until(async () => (await pendingCount()) === 0);
    await worker.stop();
    expect(await effects(eventId)).toBe(0);
  }, 30_000);

  it('carries the correlation id from the HTTP request to the consumer', async () => {
    const app = createApp('batch');
    app.post('/emit', async (req, res) => {
      res.json({ id: await emit(producer.db, req.correlationId) });
    });
    const seen = new Map<string, string | undefined>();
    const relay = startRelay({ db: producer.db, service: 'batch', pollMs: 20 });
    const worker = consume({
      db: consumer.db,
      service: 'workflow',
      ...options,
      handlers: {
        BatchSubmitted: async (_tx, e) => {
          seen.set(e.event_id, correlation.getStore()?.correlationId);
        },
      },
    });
    const res = await request(app).post('/emit').set('x-correlation-id', 'corr-from-browser');
    await until(() => seen.has(res.body.id));
    await Promise.all([relay.stop(), worker.stop()]);
    expect(seen.get(res.body.id)).toBe('corr-from-browser');
    expect((await request(app).get('/health')).body).toMatchObject({ db: 'ok', redis: 'ok' });
  }, 30_000);
});
