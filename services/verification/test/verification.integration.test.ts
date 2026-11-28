// Real Postgres + Redis, with no other service running: this process only reads the issuance stream.
// Scenarios 6 (verification keeps working), 7 (cancellation + partner webhooks), 10 (bulk + rate limit),
// 11 (rebuild from events). Events are published here in the contract's shape; nothing imports issuance.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, inArray } from 'drizzle-orm';
import { CompactSign, exportJWK, generateKeyPair } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HEADERS, STREAMS, type EventPayload, type EventType, type VerifyResult } from '@diva/contracts';
import { consume, createDb, getRedis, type Db } from '@diva/platform';
import { createVerificationApp } from '../src/app';
import { migrate } from '../src/db/migrate';
import { certStatus, partnerChecks, webhookDeliveries } from '../src/db/schema';
import { loadIssuerPublicKey, type IssuerPublicKey } from '../src/domain/credential';
import { createRedisRateLimiter } from '../src/domain/token-bucket';
import { verifyWebhookSignature } from '../src/domain/webhook-signature';
import { verificationHandlers } from '../src/projection';
import { rebuildReadModel } from '../src/rebuild';
import { seedDemoPartners } from '../src/seed';
import { requeueFailedWebhooks, startWebhookWorker } from '../src/webhooks/outgoing';
import { verifyNumbers } from '../src/verify';
import { lockTestInfra } from './test-lock';

const enabled = process.env.DIVA_INTEGRATION === '1';
const DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/diva_iv';
const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/3';
const consumeOptions = { retryMs: 200, claimIdleMs: 500, claimEveryMs: 200, blockMs: 100 };

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 20_000, what = 'condition') {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`${what} not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!enabled)('verification against real Postgres and Redis', () => {
  let opened: ReturnType<typeof createDb>;
  let db: Db;
  let publicKey: IssuerPublicKey;
  let privateKey: CryptoKey;
  let consumer: ReturnType<typeof consume> | undefined;
  let app: ReturnType<typeof createVerificationApp>;
  let hooksPort: number;
  let sequence = 0;
  let unlock: (() => Promise<void>) | undefined;
  const startConsumer = () => (consumer = consume({ db, service: 'verification', handlers: verificationHandlers, ...consumeOptions }));

  beforeAll(async () => {
    process.env.DATABASE_URL = DATABASE_URL;
    process.env.REDIS_URL = REDIS_URL;
    if (!/\/diva_iv$/.test(DATABASE_URL) || !/\/3$/.test(REDIS_URL)) {
      throw new Error('integration tests only reset the diva_iv database and Redis index 3');
    }
    opened = createDb('verification');
    db = opened.db;
    unlock = await lockTestInfra(opened.pool);
    await migrate(opened.pool);
    await opened.pool.query(
      `TRUNCATE verification.cert_status, verification.partner_checks, verification.webhook_deliveries,
                verification.partners, verification.inbox`,
    );
    const redis = getRedis();
    await redis.del(STREAMS.issuance, ...(await redis.keys('bull:diva.*')), ...(await redis.keys('diva:ratelimit:*')));

    const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    privateKey = pair.privateKey;
    publicKey = await loadIssuerPublicKey(JSON.stringify(await exportJWK(pair.publicKey)));

    // A free port for the partner receiver: reserved now, nothing listens until a test starts it.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    hooksPort = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    await seedDemoPartners(db, `http://127.0.0.1:${hooksPort}`);

    app = createVerificationApp({
      db,
      publicKey,
      limiter: createRedisRateLimiter(redis, { capacity: 1000, refillPerSec: 1000 }),
    });
    startConsumer();
  }, 300_000); // may wait for another session's test run

  afterAll(async () => {
    await consumer?.stop();
    await unlock?.();
    await opened?.pool.end();
    await getRedis().quit();
  });

  async function emit<T extends EventType>(type: T, aggregateId: string, version: number, payload: EventPayload<T>) {
    const envelope = {
      event_id: randomUUID(),
      type,
      aggregate_id: aggregateId,
      aggregate_version: version,
      occurred_at: new Date().toISOString(),
      correlation_id: 'test-verification',
      producer: 'issuance',
      payload,
    };
    await getRedis().xadd(STREAMS.issuance, '*', 'envelope', JSON.stringify(envelope));
  }

  /** A certificate as issuance would announce it: signed claims inside the event. */
  async function newCertificate(holderName = 'Ravi Kumar') {
    sequence += 1;
    const claims = {
      certificateId: randomUUID(),
      certificateNumber: `DIVA-2026-${String(sequence).padStart(6, '0')}`,
      candidateId: `ENR-TEST-${sequence}`,
      holderName,
      courseId: 'course-test',
      courseName: 'Sample Course',
      batchId: 'batch-test',
      ruleVersionId: 'rv-test',
      issuedAt: '2026-11-28T10:00:00.000Z',
    };
    const credentialJws = await new CompactSign(new TextEncoder().encode(JSON.stringify(claims)))
      .setProtectedHeader({ alg: 'EdDSA' })
      .sign(privateKey);
    return { ...claims, credentialJws };
  }

  type Cert = Awaited<ReturnType<typeof newCertificate>>;
  const issue = (c: Cert) => emit('CertificateIssued', c.certificateId, 1, c);
  const cancel = (c: Cert, version = 2) =>
    emit('CertificateCancelled', c.certificateId, version, {
      certificateId: c.certificateId,
      certificateNumber: c.certificateNumber,
      reason: 'issued in error',
      cancelledBy: 'test-state-1',
    });
  const replace = (old: Cert, next: Cert) =>
    emit('CertificateReplaced', old.certificateId, 2, {
      certificateId: old.certificateId,
      certificateNumber: old.certificateNumber,
      replacedByCertificateId: next.certificateId,
      replacedByNumber: next.certificateNumber,
      reason: 'correction',
    });

  const check = async (number: string): Promise<VerifyResult> => (await request(app).get(`/verify/${number}`)).body;
  const statusBecomes = (number: string, status: string) =>
    until(async () => (await check(number)).status === status, 20_000, `${number} ${status}`);
  const partner = (key: string, numbers: unknown, target = app) =>
    request(target).post('/partner/verify').set(HEADERS.apiKey, key).send({ numbers });

  it('public verify: masked name only; unknown and malformed numbers are NOT_FOUND', async () => {
    const cert = await newCertificate();
    await issue(cert);
    await statusBecomes(cert.certificateNumber, 'VALID');
    const res = await request(app).get(`/verify/${cert.certificateNumber}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'VALID', holderNameMasked: 'R*** K***', courseName: 'Sample Course' });
    for (const secret of ['Ravi', 'Kumar', cert.candidateId, cert.credentialJws]) expect(res.text).not.toContain(secret);
    expect((await check('DIVA-2026-999999')).status).toBe('NOT_FOUND');
    expect((await check('nonsense')).status).toBe('NOT_FOUND');
  });

  it('a record whose signature does not verify is INVALID', async () => {
    const cert = await newCertificate();
    const other = await newCertificate('Someone Else');
    await issue({ ...cert, credentialJws: other.credentialJws });
    await statusBecomes(cert.certificateNumber, 'INVALID');
    expect((await check(cert.certificateNumber)).holderNameMasked).toBeUndefined();
  });

  it('a cancellation that overtakes the issue stays cancelled; a repeated issue does not revive it', async () => {
    const cert = await newCertificate();
    await cancel(cert, 3);
    await statusBecomes(cert.certificateNumber, 'CANCELLED');
    await issue(cert);
    await issue(cert);
    await until(async () => (await check(cert.certificateNumber)).holderNameMasked !== undefined);
    expect((await check(cert.certificateNumber)).status).toBe('CANCELLED');
  });

  it('a replaced certificate points to the new number', async () => {
    const [old, next] = [await newCertificate(), await newCertificate()];
    await issue(old);
    await issue(next);
    await replace(old, next);
    await statusBecomes(old.certificateNumber, 'REPLACED');
    expect((await check(old.certificateNumber)).replacedBy).toBe(next.certificateNumber);
    expect((await check(next.certificateNumber)).status).toBe('VALID');
  });

  it('scenario 6: answers with every other service down; events sent meanwhile are processed after restart', async () => {
    const before = await newCertificate();
    await issue(before);
    await statusBecomes(before.certificateNumber, 'VALID');
    // Only this service is running here: no workflow, no issuance. Verification still answers.
    await consumer!.stop();
    const during = await newCertificate();
    await issue(during);
    await cancel(before);
    expect((await check(before.certificateNumber)).status).toBe('VALID');
    expect((await check(during.certificateNumber)).status).toBe('NOT_FOUND');
    startConsumer();
    await statusBecomes(during.certificateNumber, 'VALID');
    await statusBecomes(before.certificateNumber, 'CANCELLED');
  });

  describe('partner API', () => {
    it('rejects a missing or wrong key', async () => {
      expect((await request(app).post('/partner/verify').send({ numbers: ['DIVA-2026-000001'] })).status).toBe(401);
      const res = await partner('test-partner-z', ['DIVA-2026-000001']);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    it('scenario 10: 1000 numbers give one result each in order; 1001 give 413', async () => {
      const real = await newCertificate();
      await issue(real);
      await statusBecomes(real.certificateNumber, 'VALID');
      const numbers = Array.from({ length: 1000 }, (_, i) => `DIVA-2025-${String(i + 1).padStart(6, '0')}`);
      numbers[10] = real.certificateNumber;
      numbers[11] = 'garbage';
      numbers[999] = real.certificateNumber; // asked twice, answered twice
      const res = await partner('test-partner-a', numbers);
      expect(res.status).toBe(200);
      const results = res.body.results as VerifyResult[];
      expect(results.map((r) => r.certificateNumber)).toEqual(numbers);
      expect(results[10]!.status).toBe('VALID');
      expect(results[999]!.status).toBe('VALID');
      expect(results[11]!.status).toBe('NOT_FOUND');
      expect(results.filter((r) => r.status === 'NOT_FOUND')).toHaveLength(998);
      const over = await partner('test-partner-a', [...numbers, 'DIVA-2025-002000']);
      expect(over.status).toBe(413);
      expect(over.body.error.code).toBe('TOO_MANY_ITEMS');
      expect((await partner('test-partner-a', [])).status).toBe(422);
      expect((await partner('test-partner-a', 'DIVA-2025-000001')).status).toBe(422);
    });

    it('scenario 10: over the limit gives 429 + Retry-After for that key only, and the bucket refills', async () => {
      await getRedis().del(...['a', 'b'].map((l) => `diva:ratelimit:test:test-partner-${l}`));
      const limiter = createRedisRateLimiter(getRedis(), { capacity: 3, refillPerSec: 1 }, 'diva:ratelimit:test:');
      const limited = createVerificationApp({ db, publicKey, limiter });
      const numbers = ['DIVA-2025-000001'];
      const first = await Promise.all(Array.from({ length: 8 }, () => partner('test-partner-a', numbers, limited)));
      expect(first.filter((r) => r.status === 200)).toHaveLength(3);
      const refused = first.filter((r) => r.status === 429);
      expect(refused).toHaveLength(5);
      expect(refused[0]!.body.error.code).toBe('RATE_LIMITED');
      expect(Number(refused[0]!.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect((await partner('test-partner-b', numbers, limited)).status).toBe(200);
      await sleep(1100);
      expect((await partner('test-partner-a', numbers, limited)).status).toBe(200);
    });
  });

  describe('scenario 7: cancellation reaches partners that were offline', () => {
    type Hook = { path: string; headers: IncomingHttpHeaders; body: string };
    const received: Hook[] = [];
    let server: Server | undefined;
    let worker: ReturnType<typeof startWebhookWorker>;

    const startReceiver = () =>
      new Promise<void>((resolve) => {
        server = createServer((req, res) => {
          let body = '';
          req.on('data', (c) => (body += c));
          req.on('end', () => {
            received.push({ path: req.url!, headers: req.headers, body });
            res.writeHead(200).end();
          });
        }).listen(hooksPort, '127.0.0.1', resolve);
      });

    beforeAll(() => {
      worker = startWebhookWorker({ db, sweepMs: 100, backoffMs: () => 100, requeueAfterMs: 500, timeoutMs: 1000 });
    });
    afterAll(async () => {
      await worker?.stop();
      server?.closeAllConnections();
      server?.close();
    });

    it('verify shows it at once; the signed webhook arrives once when the partner is back', async () => {
      const cert = await newCertificate();
      const next = await newCertificate();
      await issue(cert);
      await statusBecomes(cert.certificateNumber, 'VALID');
      expect((await partner('test-partner-a', [cert.certificateNumber])).status).toBe(200);
      // partner a is offline now: nothing listens on its URL
      await cancel(cert);
      await statusBecomes(cert.certificateNumber, 'CANCELLED');
      const row = async () =>
        (await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.certificateNumber, cert.certificateNumber)))[0];
      await until(async () => ((await row())?.attempts ?? 0) >= 10, 25_000, '10 failed tries');
      expect((await row())!.status).toBe('PENDING');
      expect(received).toHaveLength(0);

      await startReceiver();
      await until(async () => (await row())!.status === 'DELIVERED', 20_000, 'delivered');
      await sleep(1500); // time for any duplicate to show up
      expect(received).toHaveLength(1);
      const hook = received[0]!;
      expect(hook.path).toBe('/partner-hooks/test-partner-a');
      expect(JSON.parse(hook.body)).toMatchObject({
        webhookId: (await row())!.webhookId,
        type: 'CertificateCancelled',
        certificateNumber: cert.certificateNumber,
      });
      expect(
        verifyWebhookSignature(
          'test-webhook-secret-a',
          hook.headers[HEADERS.signature] as string,
          hook.headers[HEADERS.timestamp] as string,
          hook.body,
          Math.floor(Date.now() / 1000),
        ),
      ).toEqual({ ok: true });

      // a replacement tells the partner the new number; a partner that never asked hears nothing
      await issue(next);
      const third = await newCertificate();
      await issue(third);
      await statusBecomes(third.certificateNumber, 'VALID');
      await partner('test-partner-a', [next.certificateNumber]);
      await replace(next, third);
      await until(() => received.length === 2, 20_000, 'replacement webhook');
      expect(JSON.parse(received[1]!.body)).toMatchObject({ type: 'CertificateReplaced', replacedBy: third.certificateNumber });
      expect(received.every((h) => h.path.endsWith('test-partner-a'))).toBe(true);
    }, 90_000);

    it('a check recorded just as the status changed is caught by the sweeper; a later check gets no webhook', async () => {
      const cert = await newCertificate();
      await issue(cert);
      await cancel(cert);
      await statusBecomes(cert.certificateNumber, 'CANCELLED');
      // partner b was told CANCELLED: nothing to send
      await partner('test-partner-b', [cert.certificateNumber]);
      await sleep(600);
      const rows = () => db.select().from(webhookDeliveries).where(eq(webhookDeliveries.certificateNumber, cert.certificateNumber));
      expect(await rows()).toHaveLength(0);
      // partner a read VALID before the change but its check was written after the event was handled
      await db.insert(partnerChecks).values({ partnerId: 'test-partner-a', certificateNumber: cert.certificateNumber, sawNotFinal: true });
      await until(async () => (await rows())[0]?.status === 'DELIVERED');
      expect(await rows()).toHaveLength(1);
    });
  });

  it('a notice that uses up its attempts is kept as FAILED and can be re-queued', async () => {
    const cert = await newCertificate();
    await issue(cert);
    await statusBecomes(cert.certificateNumber, 'VALID');
    await partner('test-partner-b', [cert.certificateNumber]);
    await cancel(cert);
    await statusBecomes(cert.certificateNumber, 'CANCELLED');
    const row = async () =>
      (await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.certificateNumber, cert.certificateNumber)))[0]!;
    const fast = { db, sweepMs: 100, backoffMs: () => 50, requeueAfterMs: 300, timeoutMs: 500 };
    let worker = startWebhookWorker({ ...fast, maxAttempts: 3 }); // nothing listens on the partner URL now
    await until(async () => (await row()).status === 'FAILED', 20_000, 'FAILED');
    expect((await row()).attempts).toBe(3);
    await sleep(600);
    expect((await row()).attempts).toBe(3); // given up means no more tries
    await worker.stop();

    let hits = 0;
    const server = createServer((_req, res) => (hits++, res.writeHead(200).end()));
    await new Promise<void>((resolve) => server.listen(hooksPort, '127.0.0.1', resolve));
    worker = startWebhookWorker(fast);
    try {
      expect(await requeueFailedWebhooks(db, 'test-partner-b')).toBe(1);
      await until(async () => (await row()).status === 'DELIVERED', 20_000, 'delivered after re-queue');
      expect(hits).toBe(1);
    } finally {
      await worker.stop();
      server.closeAllConnections();
      server.close();
    }
  }, 60_000);

  it('scenario 11: a lost read model is rebuilt from the stream and gives the same answers', async () => {
    const certs = [await newCertificate('Asha Test'), await newCertificate('Bala Test'), await newCertificate('Chitra Test')];
    for (const c of certs) await issue(c);
    await cancel(certs[1]!);
    await replace(certs[2]!, certs[0]!);
    await statusBecomes(certs[1]!.certificateNumber, 'CANCELLED');
    await statusBecomes(certs[2]!.certificateNumber, 'REPLACED');

    const numbers = (await db.select({ n: certStatus.certificateNumber }).from(certStatus)).map((r) => r.n).sort();
    const at = new Date();
    const before = await verifyNumbers(db, publicKey, numbers, at);
    const webhooksBefore = (await db.select().from(webhookDeliveries)).length;
    expect(numbers.length).toBeGreaterThanOrEqual(10);

    await db.delete(certStatus).where(inArray(certStatus.certificateNumber, numbers));
    expect((await verifyNumbers(db, publicKey, numbers, at)).every((r) => r.status === 'NOT_FOUND')).toBe(true);

    // one broken entry in the history must not stop the rebuild
    await emit('CertificateCancelled', 'broken', 9, {} as never);
    const outcome = await rebuildReadModel(db, getRedis());
    expect(outcome.invalid).toBe(1);
    expect(await verifyNumbers(db, publicKey, numbers, at)).toEqual(before);
    expect((await db.select().from(webhookDeliveries)).length).toBe(webhooksBefore); // no second notices
  });

  it('rebuild refuses to wipe the answers when the stream is empty', async () => {
    await expect(rebuildReadModel(db, getRedis(), 'diva.events.test-empty')).rejects.toThrow(/empty/);
    expect((await db.select().from(certStatus)).length).toBeGreaterThan(0);
  });
});
