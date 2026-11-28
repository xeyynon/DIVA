// Scenarios 4 and 5 with real Postgres + Redis: 75 certificates, a failing WhatsApp provider, and a delivery
// worker process that is killed mid-way and restarted.
// These runs reset diva_iv and share its delivery queue (Redis /3), so two runs at once break each other. A Postgres
// advisory lock (test-lock.ts) makes a second run wait; a worker or service started by hand on diva_iv is not held back.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getRedis, outboxTable, type Db } from '@diva/platform';
import { createIssuanceApp } from '../src/app';
import { certificates, deliveryResends } from '../src/db/schema';
import { loadIssuerKey, type IssuerKey } from '../src/domain/credential';
import { startDeliveryWorker } from '../src/delivery/queue';
import { createHttpSender } from '../src/delivery/providers';
import { issuanceHandlers } from '../src/handlers';
import { startFakeProvider } from './fake-provider';
import { startSimulator } from './real-simulator';
import {
  approval,
  bearer,
  candidates,
  DATABASE_URL,
  enabled,
  freshIssuanceDb,
  REDIS_URL,
  submission,
  TEST_JWT_SECRET,
  testIssuerJwk,
  until,
} from './support';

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
  }, 300_000); // may wait for another session's test run

  afterAll(async () => {
    for (const child of children) child.kill('SIGKILL');
    await opened?.close();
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
        // A message caught by a kill is retried on its own channel until the last attempt. With 30% refusals, 8 attempts
        // make a run that reaches that fallback (and a second message) about 1 in 5,000 per caught message.
        DELIVERY_ATTEMPTS: '8',
      },
    });
    children.push(child);
    return child;
  }

  it('scenario 4/5: worker killed mid-way and restarted, exactly one certificate and one successful send each', async () => {
    const sim = await startSimulator({ whatsappFailRate: 0.3, answerDelayMs: 150, seed: 7 });
    try {
      const batchId = await approveBatch(75, 'CRASH', 5);
      expect(await rowsOf(batchId)).toHaveLength(75);
      const sentForBatch = async () => {
        const ids = new Set((await rowsOf(batchId)).map((r) => r.certificateId));
        return (await sim.sent()).filter((m) => ids.has(m.idempotencyKey));
      };

      let worker = startWorkerProcess(sim.url);
      let pendingAtKills = 0;
      // Two crashes, so that several in-flight messages are caught between "accepted" and "recorded".
      for (const after of [20, 45]) {
        await until(async () => (await sentForBatch()).length >= after, 60_000, `${after} messages before a crash`);
        const exited = new Promise((resolve) => worker.once('exit', resolve));
        worker.kill('SIGKILL');
        await exited;
        const pending = (await rowsOf(batchId)).filter((r) => r.deliveryState === 'PENDING').length;
        expect(pending).toBeGreaterThan(0); // it really died with work left
        pendingAtKills += pending;
        worker = startWorkerProcess(sim.url);
      }
      await until(
        async () => (await rowsOf(batchId)).every((r) => r.deliveryState !== 'PENDING'),
        90_000,
        'all deliveries after the restarts',
      );
      worker.kill('SIGKILL');

      const rows = await rowsOf(batchId);
      expect(rows).toHaveLength(75);
      expect(new Set(rows.map((r) => r.candidateId)).size).toBe(75);
      expect(rows.filter((r) => r.deliveryState === 'FAILED')).toHaveLength(0);
      // exactly one successful message per certificate, whatever the channel (the simulator's own record)
      const sent = await sentForBatch();
      const twice = rows.filter((r) => sent.filter((m) => m.idempotencyKey === r.certificateId).length !== 1);
      expect(twice.map((r) => r.certificateNumber)).toEqual([]);
      expect(sent).toHaveLength(75);
      expect(sent.some((m) => m.channel === 'sms')).toBe(true);
      for (const row of rows) {
        const channel = sent.find((m) => m.idempotencyKey === row.certificateId)!.channel;
        expect(row.deliveryState).toBe(channel === 'whatsapp' ? 'DELIVERED_WHATSAPP' : 'DELIVERED_SMS');
      }
      const ids = new Set(rows.map((r) => r.certificateId));
      const delivered = (await db.select().from(outbox).where(eq(outbox.type, 'CertificateDelivered'))).filter((e) =>
        ids.has(e.aggregateId),
      );
      expect(delivered).toHaveLength(75);
      expect(new Set(delivered.map((e) => e.aggregateId)).size).toBe(75);
      console.log(`scenario 4/5: ${pendingAtKills} pending in total at the two kills`);
    } finally {
      await sim.close();
    }
  }, 180_000);

  it('a message accepted before a crash is not sent again on the other channel when the retry is refused', async () => {
    const provider = await startFakeProvider({ refuseRepeats: 2 });
    const batchId = await approveBatch(1, 'AMBIGUOUS');
    const [row] = await rowsOf(batchId);
    const urls = { whatsapp: `${provider.url}/whatsapp/send`, sms: `${provider.url}/sms/send` };
    const send = createHttpSender(urls);
    // What a killed worker leaves behind: accepted by WhatsApp, in-flight marker set, nothing recorded.
    await send('whatsapp', {
      to: row!.phone,
      certificateNumber: row!.certificateNumber,
      link: 'x',
      idempotencyKey: row!.certificateId,
    });
    await db.update(certificates).set({ deliveryInflight: 'whatsapp' }).where(eq(certificates.certificateId, row!.certificateId));
    const worker = startDeliveryWorker({ db, send, webUrl: 'http://web.test', baseDelayMs: 50, sweepMs: 100 });
    try {
      await until(async () => (await rowsOf(batchId))[0]!.deliveryState !== 'PENDING');
      expect((await rowsOf(batchId))[0]!.deliveryState).toBe('DELIVERED_WHATSAPP');
      expect(provider.sent.map((s) => s.channel)).toEqual(['whatsapp']);
    } finally {
      await worker.stop();
      await provider.close();
    }
  }, 60_000);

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

  it('a failed delivery can be sent again by the state office: delivered once, and recorded', async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const sim = await startSimulator({ whatsappFailRate: 0, answerDelayMs: 0, seed: 1 });
    await sim.control('whatsapp', 'fail');
    await sim.control('sms', 'fail');
    const batchId = await approveBatch(2, 'RESEND');
    const worker = startDeliveryWorker({
      db,
      send: createHttpSender({ whatsapp: `${sim.url}/whatsapp/send`, sms: `${sim.url}/sms/send` }, 1000),
      webUrl: 'http://web.test',
      maxAttempts: 2,
      baseDelayMs: 50,
      sweepMs: 100,
      requeueAfterMs: 1000,
    });
    try {
      await until(async () => (await rowsOf(batchId)).every((r) => r.deliveryState === 'FAILED'), 30_000, 'FAILED');
      const [cert, other] = await rowsOf(batchId);
      const app = createIssuanceApp({ db, issuer, publicJwk: {}, webUrl: 'http://web.test' });
      const resend = async (id: string, role: 'STATE_OFFICER' | 'CENTRE' = 'STATE_OFFICER') =>
        request(app).post(`/certificates/${id}/resend`).set('authorization', await bearer({ role }));

      expect((await resend(cert!.certificateId, 'CENTRE')).status).toBe(403);
      expect((await request(app).post(`/certificates/${cert!.certificateId}/resend`)).status).toBe(401);
      expect((await resend(randomUUID())).status).toBe(404);

      await sim.control('whatsapp', 'ok');
      await sim.control('sms', 'ok');
      const both = await Promise.all([resend(cert!.certificateId), resend(cert!.certificateId)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(both.find((r) => r.status === 200)!.body).toMatchObject({ delivery: 'PENDING', status: 'VALID' });

      const row = async () =>
        (await db.select().from(certificates).where(eq(certificates.certificateId, cert!.certificateId)))[0]!;
      await until(async () => (await row()).deliveryState === 'DELIVERED_WHATSAPP', 30_000, 'delivered after resend');
      await new Promise((r) => setTimeout(r, 500));
      const sent = (await sim.sent()).filter((m) => m.idempotencyKey === cert!.certificateId);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.repeats).toBe(0);
      // the one that was not asked for stays failed
      expect((await sim.sent()).filter((m) => m.idempotencyKey === other!.certificateId)).toHaveLength(0);

      const log = await db.select().from(deliveryResends).where(eq(deliveryResends.certificateId, cert!.certificateId));
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ requestedBy: 'test-user', failedAttempts: 2 });
      expect(log[0]!.failedError).toContain('503');
      expect(Date.now() - log[0]!.requestedAt.getTime()).toBeLessThan(60_000);
      const events = (await db.select().from(outbox).where(eq(outbox.aggregateId, cert!.certificateId))).sort(
        (a, b) => a.aggregateVersion - b.aggregateVersion,
      );
      expect(events.map((e) => [e.type, e.aggregateVersion])).toEqual([
        ['CertificateIssued', 1],
        ['CertificateDeliveryFailed', 2],
        ['CertificateDelivered', 3],
      ]);

      expect((await resend(cert!.certificateId)).status).toBe(409); // already delivered
      await db.update(certificates).set({ status: 'CANCELLED' }).where(eq(certificates.certificateId, other!.certificateId));
      expect((await resend(other!.certificateId)).status).toBe(409); // failed, but no longer valid
    } finally {
      await worker.stop();
      await sim.close();
    }
  }, 90_000);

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
        `http://web.test/certificate/${second.certificateNumber}?t=${second.downloadToken}`,
      );
    } finally {
      await worker.stop();
      await provider.close();
    }
  }, 60_000);
});
