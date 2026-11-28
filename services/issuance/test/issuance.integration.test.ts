// Real Postgres + Redis: issuing on approval, ordering, duplicates, the unique rules and the HTTP routes.
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { compactVerify, importJWK, SignJWT } from 'jose';
import QRCode from 'qrcode';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CertificateIssued, STREAMS, type JwtClaims } from '@diva/contracts';
import { consume, getRedis, inboxTable, outboxTable, startRelay, type Db } from '@diva/platform';
import { createIssuanceApp } from '../src/app';
import { batchSubmissions, certificates } from '../src/db/schema';
import { loadIssuerKey, publicJwkOf, type IssuerKey } from '../src/domain/credential';
import { issuanceHandlers } from '../src/handlers';
import {
  approval,
  bearer,
  candidates,
  enabled,
  freshIssuanceDb,
  publish,
  submission,
  TEST_JWT_SECRET,
  testIssuerJwk,
  until,
} from './support';

const options = { retryMs: 200, claimIdleMs: 500, claimEveryMs: 200, blockMs: 100 };
const outbox = outboxTable('issuance');

describe.skipIf(!enabled)('issuance against real Postgres and Redis', () => {
  let opened: Awaited<ReturnType<typeof freshIssuanceDb>>;
  let db: Db;
  let jwkJson: string;
  let issuer: IssuerKey;
  let consumer: ReturnType<typeof consume>;
  const start = () => consume({ db, service: 'issuance', handlers: issuanceHandlers({ issuer }), ...options });

  beforeAll(async () => {
    opened = await freshIssuanceDb();
    db = opened.db;
    jwkJson = await testIssuerJwk();
    issuer = await loadIssuerKey(jwkJson);
    consumer = start();
  }, 300_000); // may wait for another session's test run

  afterAll(async () => {
    await consumer?.stop();
    await opened?.close();
    await getRedis().quit();
  });

  const certsOf = (batchId: string) => db.select().from(certificates).where(eq(certificates.batchId, batchId));
  const eventsOf = async (type: string) => db.select().from(outbox).where(eq(outbox.type, type));

  it('approval that arrives before its submission is retried until the list is there', async () => {
    const batchId = randomUUID();
    await publish('workflow', 'BatchApproved', batchId, 3, approval(batchId, 1));
    await new Promise((r) => setTimeout(r, 800));
    expect(await certsOf(batchId)).toHaveLength(0);

    await publish('batch', 'BatchSubmitted', batchId, 1, submission(batchId, candidates(3, 'EARLY', 1)));
    await until(async () => (await certsOf(batchId)).length === 3, 20_000, 'certificates after the late submission');
  });

  it('75 approved candidates: one signed certificate and one event each, even if the approval comes twice', async () => {
    const batchId = randomUUID();
    await publish('batch', 'BatchSubmitted', batchId, 1, submission(batchId, candidates(75, 'BIG', 5)));
    const first = await publish('workflow', 'BatchApproved', batchId, 3, approval(batchId));
    await getRedis().xadd(STREAMS.workflow, '*', 'envelope', JSON.stringify(first)); // same event again
    await publish('workflow', 'BatchApproved', batchId, 3, approval(batchId)); // same approval, new event id
    await publish('batch', 'BatchSubmitted', `${batchId}-after`, 1, submission(`${batchId}-after`, []));

    await until(async () => (await certsOf(batchId)).length === 75, 30_000, '75 certificates');
    await until(async () => {
      const pending = (await getRedis().xpending(STREAMS.workflow, 'issuance')) as [number];
      return pending[0] === 0;
    });
    const rows = await certsOf(batchId);
    expect(rows).toHaveLength(75);
    expect(new Set(rows.map((r) => r.candidateId)).size).toBe(75);
    expect(new Set(rows.map((r) => r.certificateNumber)).size).toBe(75);
    expect(rows.every((r) => /^DIVA-\d{4}-\d{6}$/.test(r.certificateNumber))).toBe(true);

    const issued = (await eventsOf('CertificateIssued')).filter((e) => (e.payload as { batchId: string }).batchId === batchId);
    expect(issued).toHaveLength(75);
    const key = await importJWK(publicJwkOf(jwkJson), 'EdDSA');
    const payload = CertificateIssued.parse(issued[0]!.payload);
    const verified = await compactVerify(payload.credentialJws, key);
    const { credentialJws: _jws, ...claims } = payload;
    expect(JSON.parse(new TextDecoder().decode(verified.payload))).toEqual(claims);
  });

  it('uses exactly the submission version that was approved', async () => {
    const batchId = randomUUID();
    await publish('batch', 'BatchSubmitted', batchId, 2, submission(batchId, candidates(2, 'V2')));
    await publish('batch', 'BatchSubmitted', batchId, 1, submission(batchId, candidates(4, 'V1'))); // late, older
    await until(async () => (await db.select().from(batchSubmissions).where(eq(batchSubmissions.batchId, batchId))).length === 2);
    await publish('workflow', 'BatchApproved', batchId, 5, approval(batchId, 2));
    await until(async () => (await certsOf(batchId)).length === 2);
    expect((await certsOf(batchId)).map((r) => r.candidateId).sort()).toEqual(['V2-001', 'V2-002']);
  });

  it('never gives one candidate two valid certificates for a course', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    for (const batchId of [a, b]) {
      await publish('batch', 'BatchSubmitted', batchId, 1, submission(batchId, candidates(2, 'TWICE'), { courseId: 'course-twice' }));
    }
    await publish('workflow', 'BatchApproved', a, 3, approval(a));
    await until(async () => (await certsOf(a)).length === 2);
    await publish('workflow', 'BatchApproved', b, 3, approval(b));
    await publish('batch', 'BatchSubmitted', `${b}-marker`, 1, submission(`${b}-marker`, []));
    await until(async () => {
      const pending = (await getRedis().xpending(STREAMS.workflow, 'issuance')) as [number];
      return pending[0] === 0;
    });
    await new Promise((r) => setTimeout(r, 500));
    expect(await certsOf(b)).toHaveLength(0);
    // and the database refuses it even if code tried
    const [row] = await certsOf(a);
    await expect(
      db.insert(certificates).values({ ...row!, certificateId: randomUUID(), certificateNumber: 'DIVA-2000-000001', batchId: b }),
    ).rejects.toThrow();
  });

  it('events published while the consumer was stopped are processed after restart', async () => {
    await consumer.stop();
    const batchId = randomUUID();
    await publish('batch', 'BatchSubmitted', batchId, 1, submission(batchId, candidates(4, 'DOWN')));
    await publish('workflow', 'BatchApproved', batchId, 3, approval(batchId));
    expect(await certsOf(batchId)).toHaveLength(0);
    consumer = start();
    await until(async () => (await certsOf(batchId)).length === 4);
  });

  it('a failure part-way through issuing leaves nothing behind', async () => {
    const batchId = randomUUID();
    await publish('batch', 'BatchSubmitted', batchId, 1, submission(batchId, candidates(3, 'HALF')));
    await until(async () => (await db.select().from(batchSubmissions).where(eq(batchSubmissions.batchId, batchId))).length === 1);
    await consumer.stop();
    const handler = issuanceHandlers({ issuer }).BatchApproved!;
    const envelope = await publish('workflow', 'BatchApproved', batchId, 3, approval(batchId));
    await expect(
      db.transaction(async (tx) => {
        await handler(tx, envelope as never);
        throw new Error('crash before commit');
      }),
    ).rejects.toThrow('crash before commit');
    expect(await certsOf(batchId)).toHaveLength(0);
    expect((await eventsOf('CertificateIssued')).filter((e) => (e.payload as { batchId: string }).batchId === batchId)).toHaveLength(0);
    consumer = start();
    await until(async () => (await certsOf(batchId)).length === 3);
  });

  describe('candidates who get no certificate', () => {
    const inbox = inboxTable('issuance');
    const processed = (eventId: string) =>
      until(async () => (await db.select().from(inbox).where(eq(inbox.eventId, eventId))).length === 1, 20_000, 'event processed');
    const withheld = async (batchId: string, claims?: Omit<JwtClaims, 'sub' | 'name'>) => {
      process.env.JWT_SECRET = TEST_JWT_SECRET;
      const app = createIssuanceApp({ db, issuer, publicJwk: {}, webUrl: 'http://web.test' });
      const call = request(app).get(`/certificates/withheld?batchId=${batchId}`);
      return claims ? call.set('authorization', await bearer(claims)) : call;
    };
    const state = { role: 'STATE_OFFICER' } as const;

    /** Two batches of one course whose first candidate carries the same id under different names. */
    async function twoBatches() {
      const courseId = `course-withheld-${randomUUID()}`;
      const sharedId = `SAME-${randomUUID().slice(0, 8)}`;
      const row = (fullName: string) => ({ ...candidates(1, 'X')[0]!, candidateId: sharedId, fullName });
      const [a, b] = [randomUUID(), randomUUID()];
      const other = candidates(1, `OTHER-${b.slice(0, 8)}`)[0]!;
      const first = await publish('batch', 'BatchSubmitted', a, 1, submission(a, [row('Sample Alpha')], { courseId }));
      const second = await publish('batch', 'BatchSubmitted', b, 1, submission(b, [row('Sample Beta'), other], { courseId }));
      await processed(first.event_id);
      await processed(second.event_id);
      return { a, b, sharedId };
    }
    const approve = async (batchId: string) => {
      const event = await publish('workflow', 'BatchApproved', batchId, 3, approval(batchId));
      await processed(event.event_id);
    };

    it('BW-B4: a second person with the same id is withheld and listed with the existing holder', async () => {
      const { a, b, sharedId } = await twoBatches();
      await approve(a);
      await approve(b);
      const [holder] = await certsOf(a);
      expect((await certsOf(b)).map((c) => c.candidateId)).not.toContain(sharedId);
      expect(await certsOf(b)).toHaveLength(1); // the other candidate of that batch is certified

      const res = await withheld(b, state);
      expect(res.status).toBe(200);
      const expected = {
        batchId: b,
        candidateId: sharedId,
        fullName: 'Sample Beta',
        existingCertificateNumber: holder!.certificateNumber,
        existingHolderName: 'Sample Alpha',
        recordedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
      };
      expect(res.body).toEqual([expected]);
      expect(res.text).not.toContain('+91'); // no phone numbers

      // nothing withheld, and a batch issuance has never heard of
      expect((await withheld(a, state)).body).toEqual([]);
      expect((await withheld(randomUUID(), state)).body).toEqual([]);
      // approvals handled again (new event ids): still one row, and nothing recorded against the issuing batch
      await approve(b);
      await approve(a);
      expect((await withheld(b, state)).body).toHaveLength(1);
      expect((await withheld(a, state)).body).toEqual([]);
    });

    it('RV-B1: a centre and a district officer get 403 from the withheld list', async () => {
      const { a, b } = await twoBatches();
      await approve(a);
      await approve(b);
      // Even for their own batch: each row names a second person, possibly from another centre or district.
      for (const claims of [
        { role: 'CENTRE', centreId: 'C-TEST-01' },
        { role: 'CENTRE', centreId: 'C-OTHER' },
        { role: 'DISTRICT_OFFICER', district: 'North' },
        { role: 'DISTRICT_OFFICER', district: 'South' },
      ] as const) {
        for (const batchId of [b, randomUUID()]) {
          const res = await withheld(batchId, claims);
          expect(res.status, JSON.stringify(claims)).toBe(403);
          expect(res.body.error.code).toBe('FORBIDDEN');
          expect(res.text).not.toContain('Sample Alpha');
        }
      }
      expect((await withheld(b)).status).toBe(401);
      for (const role of ['STATE_OFFICER', 'QUALITY_REVIEWER'] as const) {
        const res = await withheld(b, { role });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject([{ fullName: 'Sample Beta', existingHolderName: 'Sample Alpha' }]);
      }
    });

    it('BW-B4: a certificate lost to an approval running at the same moment is withheld too', async () => {
      const { a, b, sharedId } = await twoBatches();
      const handler = issuanceHandlers({ issuer }).BatchApproved!;
      const event = (batchId: string) =>
        ({ event_id: randomUUID(), aggregate_version: 3, correlation_id: 'test-race', payload: approval(batchId) }) as never;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let held!: () => void;
      const holding = new Promise<void>((resolve) => (held = resolve));
      // Batch A has inserted but not committed when batch B looks for existing certificates.
      const first = db.transaction(async (tx) => {
        await handler(tx, event(a));
        held();
        await gate;
      });
      await holding;
      const second = db.transaction((tx) => handler(tx, event(b)));
      await new Promise((r) => setTimeout(r, 500)); // B is now waiting on A's unique index entry
      release();
      await Promise.all([first, second]);

      expect((await certsOf(b)).map((c) => c.candidateId)).not.toContain(sharedId);
      const res = await withheld(b, state);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject([{ candidateId: sharedId, fullName: 'Sample Beta', existingHolderName: 'Sample Alpha' }]);
    });
  });

  describe('HTTP', () => {
    const batchId = randomUUID();
    const secret = 'test-only-jwt-secret-0123456789abcdef';
    let app: ReturnType<typeof createIssuanceApp>;
    const token = async (claims: Omit<JwtClaims, 'sub' | 'name'>) =>
      `Bearer ${await new SignJWT({ name: 'Test User', ...claims })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject('test-user')
        .setExpirationTime('5m')
        .sign(new TextEncoder().encode(secret))}`;

    beforeAll(async () => {
      process.env.JWT_SECRET = secret;
      app = createIssuanceApp({
        db,
        issuer,
        publicJwk: publicJwkOf(jwkJson),
        webUrl: 'http://web.test',
      });
      await publish('batch', 'BatchSubmitted', batchId, 1, submission(batchId, candidates(3, 'HTTP'), { courseId: 'course-http' }));
      await publish('workflow', 'BatchApproved', batchId, 3, approval(batchId));
      await until(async () => (await certsOf(batchId)).length === 3);
    });

    const list = async () =>
      (await request(app).get(`/certificates?batchId=${batchId}`).set('authorization', await token({ role: 'STATE_OFFICER' }))).body;

    it('lists a batch for its own centre and district only', async () => {
      expect((await request(app).get(`/certificates?batchId=${batchId}`)).status).toBe(401);
      const own = await request(app)
        .get(`/certificates?batchId=${batchId}`)
        .set('authorization', await token({ role: 'CENTRE', centreId: 'C-TEST-01' }));
      expect(own.status).toBe(200);
      expect(own.body).toHaveLength(3);
      expect(JSON.stringify(own.body)).not.toContain('+91'); // no phone numbers leave the service
      for (const claims of [
        { role: 'CENTRE', centreId: 'C-OTHER' },
        { role: 'DISTRICT_OFFICER', district: 'South' },
      ] as const) {
        const res = await request(app).get(`/certificates?batchId=${batchId}`).set('authorization', await token(claims));
        expect(res.status).toBe(403);
      }
    });

    it("the PDF opens only with that certificate's own token, signed in or not", async () => {
      const [cert, other] = await list();
      const tokenOf = async (id: string) =>
        (await db.select().from(certificates).where(eq(certificates.certificateId, id)))[0]!.downloadToken;
      const path = `/certificates/${cert.certificateNumber}/pdf`;
      for (const query of ['', '?t=wrong', `?t=${await tokenOf(other.certificateId)}`]) {
        const res = await request(app).get(path + query).set('authorization', await token({ role: 'STATE_OFFICER' }));
        expect(res.status).toBe(404);
      }
      expect((await request(app).get('/certificates/DIVA-2026-999999/pdf?t=wrong')).status).toBe(404);
      const res = await request(app)
        .get(`${path}?t=${await tokenOf(cert.certificateId)}`)
        .buffer(true)
        .parse((r, done) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => done(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    });

    it('only the state office gets the candidate link (and with it the token)', async () => {
      const rows = await certsOf(batchId);
      const forState = await list();
      for (const view of forState) {
        const row = rows.find((r) => r.certificateId === view.certificateId)!;
        expect(view.candidateUrl).toBe(`http://web.test/certificate/${row.certificateNumber}?t=${row.downloadToken}`);
      }
      for (const claims of [
        { role: 'CENTRE', centreId: 'C-TEST-01' },
        { role: 'DISTRICT_OFFICER', district: 'North' },
        { role: 'QUALITY_REVIEWER' },
      ] as const) {
        const res = await request(app).get(`/certificates?batchId=${batchId}`).set('authorization', await token(claims));
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(3);
        expect(res.text).not.toContain('candidateUrl');
        for (const row of rows) expect(res.text).not.toContain(row.downloadToken);
      }
    });

    it('the holder view needs the same token and gives the full name, links and a QR', async () => {
      const [cert, other] = await list();
      const rowOf = async (id: string) => (await db.select().from(certificates).where(eq(certificates.certificateId, id)))[0]!;
      const mine = await rowOf(cert.certificateId);
      const path = `/certificates/${cert.certificateNumber}/view`;
      const wrong = ['', '?t=wrong', `?t=${(await rowOf(other.certificateId)).downloadToken}`].map((q) => path + q);
      for (const url of [...wrong, '/certificates/DIVA-2026-999999/view?t=wrong', '/certificates/nonsense/view?t=x']) {
        const res = await request(app).get(url).set('authorization', await token({ role: 'STATE_OFFICER' }));
        expect(res.status).toBe(404);
        expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'No such certificate' });
      }
      const res = await request(app).get(`${path}?t=${mine.downloadToken}`);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const verifyUrl = `http://web.test/verify/${cert.certificateNumber}`;
      expect(res.body).toEqual({
        certificateNumber: cert.certificateNumber,
        holderName: cert.holderName,
        courseName: 'Sample Course',
        issuerName: 'DIVA Skills Programme (sample issuer)',
        issuedAt: cert.issuedAt,
        status: 'VALID',
        verifyUrl,
        pdfUrl: `http://web.test/api/issuance/certificates/${cert.certificateNumber}/pdf?t=${mine.downloadToken}`,
        qrDataUrl: await QRCode.toDataURL(verifyUrl, { margin: 1, width: 360 }),
      });
      expect(res.text).not.toContain(mine.phone);
    });

    it('a cancelled certificate still answers the holder, as CANCELLED', async () => {
      const cert = (await list())[2];
      const state = await token({ role: 'STATE_OFFICER' });
      await request(app).post(`/certificates/${cert.certificateId}/cancel`).set('authorization', state).send({ reason: 'issued in error' });
      const [row] = await db.select().from(certificates).where(eq(certificates.certificateId, cert.certificateId));
      const res = await request(app).get(`/certificates/${cert.certificateNumber}/view?t=${row!.downloadToken}`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('CANCELLED');
    });

    it('only the state office cancels, once; the event follows the row', async () => {
      const [cert] = await list();
      const path = `/certificates/${cert.certificateId}/cancel`;
      const body = { reason: 'issued in error' };
      const officer = await token({ role: 'DISTRICT_OFFICER', district: 'North' });
      expect((await request(app).post(path).set('authorization', officer).send(body)).status).toBe(403);
      const state = await token({ role: 'STATE_OFFICER' });
      expect((await request(app).post(path).set('authorization', state).send({ reason: 'x' })).status).toBe(422);
      const both = await Promise.all([1, 2].map(() => request(app).post(path).set('authorization', state).send(body)));
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(both.find((r) => r.status === 200)!.body.status).toBe('CANCELLED');
      const events = (await eventsOf('CertificateCancelled')).filter((e) => e.aggregateId === cert.certificateId);
      expect(events).toHaveLength(1);
      expect(events[0]!.aggregateVersion).toBeGreaterThan(1);
      const missing = await request(app).post(`/certificates/${randomUUID()}/cancel`).set('authorization', state).send(body);
      expect(missing.status).toBe(404);
    });

    it('replacing marks the old one REPLACED and points to one new valid certificate', async () => {
      const cert = (await list())[1];
      const state = await token({ role: 'STATE_OFFICER' });
      const res = await request(app)
        .post(`/certificates/${cert.certificateId}/replace`)
        .set('authorization', state)
        .send({ fullName: 'Corrected Test Name', reason: 'spelling of the name' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'VALID', holderName: 'Corrected Test Name' });
      const after = await list();
      const old = after.find((c: { certificateId: string }) => c.certificateId === cert.certificateId);
      expect(old).toMatchObject({ status: 'REPLACED', replacedBy: res.body.certificateNumber });
      const valid = await db
        .select()
        .from(certificates)
        .where(and(eq(certificates.candidateId, cert.candidateId), eq(certificates.status, 'VALID')));
      expect(valid).toHaveLength(1);
      const replaced = (await eventsOf('CertificateReplaced')).filter((e) => e.aggregateId === cert.certificateId);
      expect(replaced).toHaveLength(1);
      const issued = (await eventsOf('CertificateIssued')).find((e) => e.aggregateId === res.body.certificateId);
      expect(issued!.payload).toMatchObject({ replaces: cert.certificateNumber });
      const again = await request(app)
        .post(`/certificates/${cert.certificateId}/replace`)
        .set('authorization', state)
        .send({ reason: 'a second time' });
      expect(again.status).toBe(409);
    });

    it('PL-B3: a replacement name with line breaks or control characters is refused and changes nothing', async () => {
      const own = randomUUID();
      await publish('batch', 'BatchSubmitted', own, 1, submission(own, candidates(1, `PLB3-${own.slice(0, 8)}`), { courseId: `course-plb3-${own}` }));
      await publish('workflow', 'BatchApproved', own, 3, approval(own));
      await until(async () => (await certsOf(own)).length === 1);
      const [cert] = await certsOf(own);
      const replace = async (fullName: string) =>
        request(app)
          .post(`/certificates/${cert!.certificateId}/replace`)
          .set('authorization', await token({ role: 'STATE_OFFICER' }))
          .send({ fullName, reason: 'spelling of the name' });
      for (const bad of ['Probe\nName', 'Probe\r\nName', 'Probe\tName', 'Probe\u0000Name', 'Probe Name']) {
        const res = await replace(bad);
        expect(res.status, JSON.stringify(bad)).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
      expect(await certsOf(own)).toEqual([cert]);
      const replaced = (await eventsOf('CertificateReplaced')).filter((e) => e.aggregateId === cert!.certificateId);
      expect(replaced).toHaveLength(0);
      // ordinary names, accents and other scripts are still accepted
      const ok = await replace('Zoë O’Brien ரவி');
      expect(ok.status).toBe(200);
      expect(ok.body.holderName).toBe('Zoë O’Brien ரவி');
    });

    it('publishes the public key, and the relay puts the events on the issuance stream', async () => {
      const jwks = await request(app).get('/.well-known/jwks.json');
      expect(jwks.body.keys[0]).toEqual(publicJwkOf(jwkJson));
      expect(JSON.stringify(jwks.body)).not.toContain('"d"');
      const relay = startRelay({ db, service: 'issuance', pollMs: 50 });
      try {
        await until(async () => (await db.select().from(outbox)).every((r) => r.publishedAt !== null));
      } finally {
        await relay.stop();
      }
      // At-least-once: every outbox event is on the stream (consumers drop a repeat through their inbox).
      const onStream = new Set(
        (await getRedis().xrange(STREAMS.issuance, '-', '+')).map(([, fields]) => JSON.parse(fields[1]!).event_id),
      );
      for (const row of await db.select().from(outbox)) expect(onStream).toContain(row.eventId);
    });
  });
});
