// Scenarios 4 and 5 with real Postgres + Redis: 75 certificates, a failing WhatsApp provider, and a delivery
// worker process that is killed mid-way and restarted.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getRedis, outboxTable, type Db } from '@diva/platform';
import { certificates } from '../src/db/schema';
import { loadIssuerKey, type IssuerKey } from '../src/domain/credential';
import { startDeliveryWorker } from '../src/delivery/queue';
import { createHttpSender } from '../src/delivery/providers';
import { issuanceHandlers } from '../src/handlers';
import { startFakeProvider } from './fake-provider';
import { approval, candidates, DATABASE_URL, enabled, freshIssuanceDb, REDIS_URL, submission, testIssuerJwk, until } from './support';

const outbox = outboxTable('issuance');
const serviceDir = fileURLToPath(new URL('..', import.meta.url));

describe.skipIf(!enabled)('delivery against real Postgres and Redis', () => {
  let opened: Awaited<ReturnType<typeof freshIssuanceDb>>;
  let db: Db;
  let issuer: IssuerKey;
  const children: ChildProcess[] = [];

  beforeAll(async () => {
    opened = await freshIssuanceDb();
    db = opened.db;
    issuer = await loadIssuerKey(await testIssuerJwk());
  });

  afterAll(async () => {
    for (const child of children) child.kill('SIGKILL');
    await opened?.pool.end();
    await getRedis().quit();
  });

  /** Runs the two handlers in transactions, as consume() would. */
  async function approveBatch(count: number, prefix: string, ineligible = 0) {
    const batchId = randomUUID();
    const handlers = issuanceHandlers({ issuer });
    const meta = { event_id: randomUUID(), correlation_id: 'test-delivery', occurred_at: new Date().toISOString() };
    await db.transaction((tx) =>
      handlers.BatchSubmitted!(tx, {
        ...meta,
        aggregate_version: 1,
        payload: submission(batchId, candidates(count, prefix, ineligible), { courseId: `course-${prefix}` }),
      } as never),
    );
    await db.transaction((tx) => handlers.BatchApproved!(tx, { ...meta, aggregate_version: 3, payload: approval(batchId) } as never));
    return batchId;
  }

  const rowsOf = (batchId: string) => db.select().from(certificates).where(eq(certificates.batchId, batchId));

  function startWorkerProcess(providerUrl: string) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/worker.ts'], {
      cwd: serviceDir,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        DATABASE_URL,
        REDIS_URL,
        SIMULATORS_URL: providerUrl,
        WHATSAPP_URL: '',
        SMS_URL: '',
        DELIVERY_CONCURRENCY: '4',
        DELIVERY_LOCK_MS: '1500',
        DELIVERY_SWEEP_MS: '200',
        DELIVERY_BASE_DELAY_MS: '100',
      },
    });
    children.push(child);
    return child;
  }

  it('scenario 4/5: worker killed mid-way and restarted, exactly one certificate and one successful send each', async () => {
    const provider = await startFakeProvider({ whatsappFailRate: 0.3, latencyMs: 150 });
    try {
      const batchId = await approveBatch(75, 'CRASH', 5);
      expect(await rowsOf(batchId)).toHaveLength(75);

      const first = startWorkerProcess(provider.url);
      await until(() => provider.sent.length >= 20, 30_000, '20 messages before the crash');
      const exited = new Promise((resolve) => first.once('exit', resolve));
      first.kill('SIGKILL');
      await exited;
      const atCrash = (await rowsOf(batchId)).filter((r) => r.deliveryState === 'PENDING').length;
      expect(atCrash).toBeGreaterThan(0); // it really died with work left

      const second = startWorkerProcess(provider.url);
      await until(
        async () => (await rowsOf(batchId)).every((r) => r.deliveryState !== 'PENDING'),
        60_000,
        'all deliveries after the restart',
      );
      second.kill('SIGKILL');

      const rows = await rowsOf(batchId);
      expect(rows).toHaveLength(75);
      expect(new Set(rows.map((r) => r.candidateId)).size).toBe(75);
      expect(rows.filter((r) => r.deliveryState === 'FAILED')).toHaveLength(0);
      // exactly one successful message per certificate, on whichever channel
      expect(provider.sent).toHaveLength(75);
      expect(new Set(provider.sent.map((s) => s.message.idempotencyKey))).toEqual(new Set(rows.map((r) => r.certificateId)));
      expect(provider.sent.some((s) => s.channel === 'sms')).toBe(true);
      for (const row of rows) {
        const channel = provider.sent.find((s) => s.message.idempotencyKey === row.certificateId)!.channel;
        expect(row.deliveryState).toBe(channel === 'whatsapp' ? 'DELIVERED_WHATSAPP' : 'DELIVERED_SMS');
      }
      const delivered = await db.select().from(outbox).where(eq(outbox.type, 'CertificateDelivered'));
      expect(delivered).toHaveLength(75);
      expect(new Set(delivered.map((e) => e.aggregateId)).size).toBe(75);
      console.log(
        `scenario 4/5: ${atCrash} pending at the kill; provider saw ${provider.repeats()} repeat call(s), answered from the idempotency key`,
      );
    } finally {
      await provider.close();
    }
  }, 120_000);

  it('both providers down: retried with backoff, then FAILED with one event', async () => {
    const provider = await startFakeProvider({ down: ['whatsapp', 'sms'] });
    const batchId = await approveBatch(2, 'FAIL');
    const worker = startDeliveryWorker({
      db,
      send: createHttpSender({ whatsapp: `${provider.url}/whatsapp/send`, sms: `${provider.url}/sms/send` }, 1000),
      webUrl: 'http://web.test',
      maxAttempts: 3,
      baseDelayMs: 50,
      sweepMs: 100,
    });
    try {
      await until(async () => (await rowsOf(batchId)).every((r) => r.deliveryState === 'FAILED'), 30_000, 'FAILED');
      const rows = await rowsOf(batchId);
      expect(rows.map((r) => r.deliveryAttempts)).toEqual([3, 3]);
      const events = (await db.select().from(outbox).where(eq(outbox.type, 'CertificateDeliveryFailed'))).filter((e) =>
        rows.some((r) => r.certificateId === e.aggregateId),
      );
      expect(events).toHaveLength(2);
      expect(events[0]!.payload).toMatchObject({ attempts: 3 });
    } finally {
      await worker.stop();
      await provider.close();
    }
  }, 60_000);

  it('sends nothing for a certificate cancelled before delivery', async () => {
    const provider = await startFakeProvider();
    const batchId = await approveBatch(2, 'CANCELLED');
    const [first] = await rowsOf(batchId);
    await db.update(certificates).set({ status: 'CANCELLED' }).where(eq(certificates.certificateId, first!.certificateId));
    const worker = startDeliveryWorker({
      db,
      send: createHttpSender({ whatsapp: `${provider.url}/whatsapp/send`, sms: `${provider.url}/sms/send` }),
      webUrl: 'http://web.test',
      sweepMs: 100,
    });
    try {
      await until(async () => (await rowsOf(batchId)).filter((r) => r.deliveryState !== 'PENDING').length === 1);
      await new Promise((r) => setTimeout(r, 500));
      expect(provider.sent.map((s) => s.message.idempotencyKey)).not.toContain(first!.certificateId);
      expect(provider.sent).toHaveLength(1);
      const second = (await rowsOf(batchId)).find((r) => r.certificateId !== first!.certificateId)!;
      expect(provider.sent[0]!.message.link).toBe(
        `http://web.test/api/issuance/certificates/${second.certificateNumber}/pdf?t=${second.downloadToken}`,
      );
    } finally {
      await worker.stop();
      await provider.close();
    }
  }, 60_000);
});
