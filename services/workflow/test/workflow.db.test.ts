// Real Postgres (database diva_bw). Skipped unless DIVA_INTEGRATION=1. Events are read from the
// outbox and handed to the consumer directly, so no Redis is needed.
import { createHmac, randomUUID } from 'node:crypto';
import { EVENT_SCHEMAS, type JwtClaims, type QueueItem } from '@diva/contracts';
import { createDb, outboxTable } from '@diva/platform';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkflowApp } from '../src/app';
import { batchHandlers } from '../src/consumers';
import { migrateWorkflow } from '../src/db/migrate';
import { auditLog, batches, votes } from '../src/db/schema';

const outbox = outboxTable('workflow');

function bearer(claims: JwtClaims): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 600;
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp })}`;
  const signature = createHmac('sha256', process.env.JWT_SECRET!).update(body).digest('base64url');
  return `Bearer ${body}.${signature}`;
}

/** Fresh ids per call, so tests never see each other's rows and nothing needs deleting. */
function people() {
  const tag = randomUUID().slice(0, 8);
  const district = `District-${tag}`;
  const centre: JwtClaims = { sub: `centre-${tag}`, name: 'Test centre', role: 'CENTRE', district, centreId: `C-${tag}` };
  const officer = (n: number, where = district): JwtClaims => ({
    sub: `officer-${n}-${tag}`,
    name: `Test officer ${n}`,
    role: 'DISTRICT_OFFICER',
    district: where,
  });
  const state = (n = 1): JwtClaims => ({ sub: `state-${n}-${tag}`, name: `Test state ${n}`, role: 'STATE_OFFICER' });
  return { tag, district, centre, officer, state };
}

describe.skipIf(process.env.DIVA_INTEGRATION !== '1')('workflow service against Postgres', () => {
  let connection: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createWorkflowApp>;

  beforeAll(async () => {
    // Never the demo database: these tests add batches.
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/diva_bw';
    process.env.JWT_SECRET = 'test-only-jwt-secret-for-automated-tests';
    connection = createDb('workflow');
    await migrateWorkflow(connection);
    await migrateWorkflow(connection); // every start runs it again
    app = createWorkflowApp(connection.db);
  });

  afterAll(async () => {
    await connection?.pool.end();
  });

  /** Hands the consumer a BatchSubmitted, as the batch service would send it. */
  async function submitted(who: ReturnType<typeof people>, batchId: string = randomUUID(), version = 1, ruleVersion = 1) {
    const candidate = (n: number, eligible: boolean) => ({
      candidateId: `ENR-${n}`,
      fullName: `Sample Candidate ${n}`,
      phone: `+91980000000${n}`,
      attendancePct: eligible ? 90 : 10,
      marks: 60,
      eligible,
      reasons: eligible ? [] : [`attendance 10% < 75% (rule v${ruleVersion})`],
    });
    const payload = EVENT_SCHEMAS.BatchSubmitted.parse({
      batchId,
      centreId: who.centre.centreId,
      district: who.district,
      courseId: 'TEST-COURSE',
      courseName: 'Test course',
      ruleVersionId: `rules-${ruleVersion}`,
      ruleVersion,
      candidates: [candidate(1, true), candidate(2, true), candidate(3, false)],
      submittedBy: who.centre.sub,
    });
    await connection.db.transaction((tx) =>
      batchHandlers.BatchSubmitted!(tx, {
        event_id: randomUUID(),
        type: 'BatchSubmitted',
        aggregate_id: batchId,
        aggregate_version: version,
        occurred_at: new Date().toISOString(),
        correlation_id: randomUUID(),
        producer: 'batch',
        payload,
      }),
    );
    return batchId;
  }

  const decide = (user: JwtClaims, batchId: string, action = 'approve', reason?: string) =>
    request(app)
      .post(`/batches/${batchId}/decision`)
      .set('authorization', bearer(user))
      .send({ action, ...(reason === undefined ? {} : { reason }) });

  const get = (user: JwtClaims, path: string) => request(app).get(path).set('authorization', bearer(user));

  const events = (batchId: string) =>
    connection.db.select().from(outbox).where(eq(outbox.aggregateId, batchId)).orderBy(asc(outbox.aggregateVersion));

  const statusOf = async (batchId: string) =>
    (await connection.db.select().from(batches).where(eq(batches.batchId, batchId)))[0]?.status;

  it('IV-B3: an approval made on the old submission is refused after a resubmit', async () => {
    const who = people();
    const batchId = await submitted(who);
    const opened = async (user: JwtClaims) =>
      ((await get(user, '/queue').expect(200)).body as QueueItem[]).find((q) => q.batchId === batchId)!.submissionVersion;
    const decideOn = (user: JwtClaims, submissionVersion: number, action = 'approve') =>
      request(app)
        .post(`/batches/${batchId}/decision`)
        .set('authorization', bearer(user))
        .send({ action, submissionVersion, ...(action === 'approve' ? {} : { reason: 'check the register' }) });

    // Officer 3 opens submission 1; officer 2 returns it and the centre sends it again.
    const seen = 1;
    await decideOn(who.officer(2), seen, 'return').expect(200);
    await submitted(who, batchId, 2, 2);

    for (const action of ['approve', 'return', 'reject']) {
      const stale = await decideOn(who.officer(3), seen, action);
      expect(stale.status).toBe(409);
      expect(stale.body.error).toMatchObject({
        code: 'CONFLICT',
        message: 'This batch was resubmitted after you opened it; reload',
      });
    }
    // An officer of another district is still told nothing but "not yours".
    await decideOn(who.officer(1, 'Elsewhere'), seen).expect(403);
    expect((await events(batchId)).map((e) => e.type)).toEqual(['BatchReturned']);
    expect(await statusOf(batchId)).toBe('SUBMITTED');

    expect(await opened(who.officer(3))).toBe(2);
    const fresh = await decideOn(who.officer(3), 2).expect(200);
    expect(fresh.body.votes.map((v: { officerId: string }) => v.officerId)).toEqual([who.officer(3).sub]);
    // A caller that sends no version is served as before.
    await decide(who.officer(1), batchId).expect(200);
    expect(await statusOf(batchId)).toBe('DISTRICT_APPROVED');
    expect((await get(who.state(), '/queue').expect(200)).body).toContainEqual(
      expect.objectContaining({ batchId, submissionVersion: 2 }),
    );
  });

  it('scenario-3: officers approving at the same instant advance the batch exactly once (20 runs)', async () => {
    const who = people();
    for (let run = 0; run < 20; run++) {
      // Two officers on even runs; a third joins on odd runs and must be told it is already decided.
      const officers = run % 2 === 0 ? [1, 2] : [1, 2, 3];
      const batchId = await submitted(who);

      const responses = await Promise.all(officers.map((n) => decide(who.officer(n), batchId)));

      expect(responses.map((r) => r.status).sort()).toEqual(officers.length === 2 ? [200, 200] : [200, 200, 409]);
      const sent = await events(batchId);
      expect(sent.map((e) => e.type)).toEqual(['BatchDistrictApproved']);
      const accepted = officers.filter((_, i) => responses[i]!.status === 200).map((n) => who.officer(n).sub);
      expect([...(sent[0]!.payload as { approverIds: string[] }).approverIds].sort()).toEqual(accepted.sort());
      expect(await statusOf(batchId)).toBe('DISTRICT_APPROVED');
    }
  });

  it('counts one officer once, even when the same approval arrives twice at the same instant', async () => {
    const who = people();
    for (let run = 0; run < 10; run++) {
      const batchId = await submitted(who);
      const responses = await Promise.all([decide(who.officer(1), batchId), decide(who.officer(1), batchId)]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await events(batchId)).toEqual([]);
      expect(await statusOf(batchId)).toBe('SUBMITTED');
    }
  });

  it('gives the final approval once, and records who decided what under which rule version', async () => {
    const who = people();
    const batchId = await submitted(who, randomUUID(), 1, 4);
    await decide(who.state(), batchId).expect(403); // too early
    await decide(who.officer(1), batchId).expect(200);
    await decide(who.officer(2), batchId).expect(200);

    const both = await Promise.all([decide(who.state(1), batchId), decide(who.state(2), batchId)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = who.state(both[0]!.status === 200 ? 1 : 2).sub;
    expect(both.find((r) => r.status === 200)!.body).toMatchObject({ batchId, status: 'STATE_APPROVED' });
    expect(both.find((r) => r.status === 200)!.body.votes).toHaveLength(3);

    const sent = await events(batchId);
    expect(sent.map((e) => [e.type, e.aggregateVersion])).toEqual([
      ['BatchDistrictApproved', 1],
      ['BatchApproved', 2],
    ]);
    expect(EVENT_SCHEMAS.BatchApproved.parse(sent[1]!.payload)).toEqual({
      batchId,
      submissionVersion: 1,
      districtApproverIds: [who.officer(1).sub, who.officer(2).sub],
      stateApproverId: winner,
    });

    const history = (await get(who.centre, `/batches/${batchId}/history`).expect(200)).body;
    expect(history.map((e: Record<string, unknown>) => [e.actorId, e.action, e.stage, e.ruleVersion])).toEqual([
      [who.centre.sub, 'submit', 'CENTRE', 4],
      [who.officer(1).sub, 'approve', 'DISTRICT', 4],
      [who.officer(2).sub, 'approve', 'DISTRICT', 4],
      [winner, 'approve', 'STATE', 4],
    ]);
    expect(history.every((e: { at: string }) => !Number.isNaN(Date.parse(e.at)))).toBe(true);
  });

  it('lets the same officers vote again on a resubmitted batch, and approves that submission', async () => {
    const who = people();
    const batchId = await submitted(who);
    await decide(who.officer(1), batchId).expect(200);
    await decide(who.officer(2), batchId, 'return').expect(422); // no reason
    await decide(who.officer(2), batchId, 'return', 'no').expect(422);
    await decide(who.officer(2), batchId, 'return', 'marks do not match the register').expect(200);
    await decide(who.officer(3), batchId).expect(409);
    await decide(who.state(), batchId).expect(409);

    await submitted(who, batchId, 2, 2);
    await decide(who.officer(1), batchId).expect(200);
    await decide(who.officer(2), batchId).expect(200);
    await decide(who.state(), batchId).expect(200);

    const sent = await events(batchId);
    expect(sent.map((e) => [e.type, e.aggregateVersion])).toEqual([
      ['BatchReturned', 1],
      ['BatchDistrictApproved', 2],
      ['BatchApproved', 3],
    ]);
    expect(sent[0]!.payload).toEqual({
      batchId,
      stage: 'DISTRICT',
      reason: 'marks do not match the register',
      by: who.officer(2).sub,
    });
    expect(sent[2]!.payload).toMatchObject({ submissionVersion: 2 });

    const history = (await get(who.officer(1), `/batches/${batchId}/history`).expect(200)).body;
    expect(history.map((e: Record<string, unknown>) => `${e.action}:${e.ruleVersion}`)).toEqual([
      'submit:1',
      'approve:1',
      'return:1',
      'submit:2',
      'approve:2',
      'approve:2',
      'approve:2',
    ]);
    expect(history[2].reason).toBe('marks do not match the register');
  });

  it('rejects for good, with the reason', async () => {
    const who = people();
    const batchId = await submitted(who);
    await decide(who.officer(1), batchId).expect(200);
    await decide(who.officer(2), batchId).expect(200);
    await decide(who.state(), batchId, 'reject', 'course was not accredited').expect(200);
    await decide(who.state(2), batchId).expect(409);
    expect((await events(batchId)).map((e) => e.type)).toEqual(['BatchDistrictApproved', 'BatchRejected']);
    expect(await statusOf(batchId)).toBe('REJECTED');
  });

  it('does not let a late or repeated BatchSubmitted reopen a newer state', async () => {
    const who = people();
    const batchId = await submitted(who, randomUUID(), 2, 2);
    await decide(who.officer(1), batchId).expect(200);
    await decide(who.officer(2), batchId).expect(200);

    await submitted(who, batchId, 1, 1);
    await submitted(who, batchId, 2, 2);

    const [row] = await connection.db.select().from(batches).where(eq(batches.batchId, batchId));
    expect(row).toMatchObject({ status: 'DISTRICT_APPROVED', submissionVersion: 2, ruleVersion: 2, eventVersion: 1 });
  });

  it('queues each officer their own work, with the votes so far', async () => {
    const who = people();
    const other = people();
    const batchId = await submitted(who);
    await submitted(other);
    const queue = async (user: JwtClaims) => (await get(user, '/queue').expect(200)).body as QueueItem[];

    await decide(who.officer(1), batchId).expect(200);
    expect(await queue(who.officer(2))).toEqual([
      {
        batchId,
        district: who.district,
        courseName: 'Test course',
        candidates: 3,
        eligible: 2,
        stage: 'DISTRICT',
        votes: 1,
        submittedAt: expect.any(String),
        submissionVersion: 1,
      },
    ]);
    expect((await queue(who.state())).map((q) => q.batchId)).not.toContain(batchId);

    await decide(who.officer(2), batchId).expect(200);
    expect(await queue(who.officer(3))).toEqual([]);
    expect((await queue(who.state())).find((q) => q.batchId === batchId)).toMatchObject({ stage: 'STATE', votes: 0 });
  });

  it('keeps outsiders out', async () => {
    const who = people();
    const other = people();
    const batchId = await submitted(who);

    await decide(other.officer(1), batchId).expect(403);
    await decide(who.centre, batchId).expect(403);
    await decide(who.officer(1), randomUUID()).expect(404);
    await decide(who.officer(1), batchId, 'delete').expect(422);
    await request(app).post(`/batches/${batchId}/decision`).send({ action: 'approve' }).expect(401);
    await get(who.centre, '/queue').expect(403);
    await get(other.officer(1), `/batches/${batchId}/history`).expect(403);
    await get(other.centre, `/batches/${batchId}/history`).expect(403);
    await get(who.state(), `/batches/${batchId}/history`).expect(200);
    await get(who.state(), `/batches/${randomUUID()}/history`).expect(404);
    expect(await events(batchId)).toEqual([]);
  });

  it('refuses to change or delete votes and history', async () => {
    const who = people();
    const batchId = await submitted(who);
    await decide(who.officer(1), batchId).expect(200);
    for (const table of [auditLog, votes]) {
      await expect(connection.db.delete(table).where(eq(table.batchId, batchId))).rejects.toMatchObject({
        cause: expect.objectContaining({ message: expect.stringContaining('append-only') }),
      });
    }
    await expect(
      connection.db.update(auditLog).set({ actorId: 'someone-else' }).where(eq(auditLog.batchId, batchId)),
    ).rejects.toThrow();
  });
});
