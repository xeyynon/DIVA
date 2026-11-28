// Real Postgres (database diva_bw). Skipped unless DIVA_INTEGRATION=1.
import { randomUUID } from 'node:crypto';
import { EVENT_SCHEMAS, HEADERS, type BatchView, type EventType, type JwtClaims } from '@diva/contracts';
import { createDb, outboxTable, type EventHandlers } from '@diva/platform';
import { and, asc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBatchApp } from '../src/app';
import { addCourse } from '../src/batches';
import { workflowHandlers } from '../src/consumers';
import { migrateBatch } from '../src/db/migrate';
import { batches, candidates, ruleVersions } from '../src/db/schema';
import { bearer, envelope, integration, people, sampleSheet, useTestDatabase } from './support';

const outbox = outboxTable('batch');

describe.skipIf(!integration)('batch service against Postgres', () => {
  let connection: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createBatchApp>;

  beforeAll(async () => {
    useTestDatabase();
    connection = createDb('batch');
    await migrateBatch(connection);
    await migrateBatch(connection); // every start runs it again
    app = createBatchApp(connection.db);
  });

  afterAll(async () => {
    await connection?.pool.end();
  });

  /** A course of its own, so publishing rules here changes nothing for anyone else. */
  async function newCourse() {
    const courseId = `TEST-${randomUUID().slice(0, 8)}`;
    await addCourse(connection.db, { courseId, name: 'Test course', rules: { minAttendancePct: 75, minMarks: 40 } }, 'test');
    return courseId;
  }

  const upload = (user: JwtClaims, courseId: string, file = sampleSheet('batch-75-valid.csv')) =>
    request(app)
      .post('/batches')
      .set('authorization', bearer(user))
      .field('courseId', courseId)
      .attach('file', file, 'batch.csv');

  const get = (user: JwtClaims, path: string) => request(app).get(path).set('authorization', bearer(user));
  const submit = (user: JwtClaims, batchId: string) =>
    request(app).post(`/batches/${batchId}/submit`).set('authorization', bearer(user));
  const publish = (user: JwtClaims, courseId: string, rules: object) =>
    request(app).post(`/courses/${courseId}/rules`).set('authorization', bearer(user)).send(rules);

  const events = (type: EventType, aggregateId: string) =>
    connection.db
      .select()
      .from(outbox)
      .where(and(eq(outbox.type, type), eq(outbox.aggregateId, aggregateId)))
      .orderBy(asc(outbox.aggregateVersion));

  const deliver = (type: keyof EventHandlers, batchId: string, version: number, payload: object) =>
    connection.db.transaction((tx) =>
      (workflowHandlers[type] as (t: typeof tx, e: unknown) => Promise<void>)(
        tx,
        envelope(type, batchId, version, payload, 'workflow'),
      ),
    );

  const ineligible = (batch: BatchView) => batch.candidates.filter((c) => !c.eligible);

  it('scenario-1: a sheet with 3 bad rows returns 3 RowErrors and saves nothing', async () => {
    const { centre } = people();
    const courseId = await newCourse();
    const correlationId = randomUUID();

    const response = await upload(centre, courseId, sampleSheet('batch-invalid-rows.csv')).set(
      HEADERS.correlationId,
      correlationId,
    );

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
    expect(response.body.error.details.map((e: { row: number; field: string }) => [e.row, e.field])).toEqual([
      [3, 'full_name'],
      [5, 'attendance_pct'],
      [7, 'candidate_id'],
    ]);
    const saved = await connection.db.select().from(batches).where(eq(batches.centreId, centre.centreId!));
    expect(saved).toEqual([]);
    const savedRows = await connection.db
      .select({ n: sql<number>`count(*)::int` })
      .from(candidates)
      .innerJoin(batches, eq(batches.batchId, candidates.batchId))
      .where(eq(batches.courseId, courseId));
    expect(savedRows[0]?.n).toBe(0);
    expect(await connection.db.select().from(outbox).where(eq(outbox.correlationId, correlationId))).toEqual([]);
  });

  it('uploads 75 candidates as a draft with reasons, and submits it once', async () => {
    const { centre } = people();
    const courseId = await newCourse();

    const created = await upload(centre, courseId);
    expect(created.status).toBe(201);
    const batch = created.body as BatchView;
    expect(batch).toMatchObject({ status: 'DRAFT', centreId: centre.centreId, district: centre.district, ruleVersion: 1 });
    expect(batch.candidates).toHaveLength(75);
    expect(batch.candidates[0]?.candidateId).toBe('ENR-0001');
    expect(ineligible(batch)).toHaveLength(7);
    expect(batch.candidates[3]?.reasons).toEqual(['attendance 62.4% < 75% (rule v1)']);
    expect(JSON.stringify(batch)).not.toContain('+9198'); // phones stay inside the service
    expect(await events('BatchSubmitted', batch.batchId)).toEqual([]);

    const both = await Promise.all([submit(centre, batch.batchId), submit(centre, batch.batchId)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const sent = await events('BatchSubmitted', batch.batchId);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.aggregateVersion).toBe(1);
    const payload = EVENT_SCHEMAS.BatchSubmitted.parse(sent[0]?.payload);
    expect(payload.candidates).toHaveLength(75);
    expect(payload).toMatchObject({ district: centre.district, submittedBy: centre.sub, ruleVersion: 1 });
  });

  it('scenario-2: a new rule version changes new decisions only; earlier batches keep theirs', async () => {
    const { centre, state } = people();
    const courseId = await newCourse();
    const old = (await upload(centre, courseId)).body as BatchView;

    const published = await publish(state, courseId, { minAttendancePct: 75, minMarks: 45 });
    expect(published.status).toBe(201);
    expect(published.body).toMatchObject({ version: 2, minMarks: 45 });
    expect(await events('RuleVersionPublished', courseId)).toHaveLength(2);

    const unchanged = (await get(centre, `/batches/${old.batchId}`)).body as BatchView;
    expect(unchanged.ruleVersion).toBe(1);
    expect(unchanged.candidates).toEqual(old.candidates);
    await submit(centre, old.batchId).expect(200);
    const [sent] = await events('BatchSubmitted', old.batchId);
    expect(sent?.payload).toMatchObject({ ruleVersion: 1 });

    const fresh = (await upload(centre, courseId)).body as BatchView;
    expect(fresh.ruleVersion).toBe(2);
    expect(ineligible(fresh)).toHaveLength(10);
    expect(ineligible(fresh).flatMap((c) => c.reasons).every((r) => r.endsWith('(rule v2)'))).toBe(true);

    const courses = (await get(centre, '/courses')).body as { courseId: string; currentRuleVersion: { version: number } }[];
    expect(courses.find((c) => c.courseId === courseId)?.currentRuleVersion.version).toBe(2);
  });

  it('shows the centre why a batch came back, and decides it again under the current rules on resubmit', async () => {
    const { centre, state, officer } = people();
    const courseId = await newCourse();
    const { batchId } = (await upload(centre, courseId)).body as BatchView;
    await submit(centre, batchId).expect(200);

    await deliver('BatchReturned', batchId, 1, { batchId, stage: 'DISTRICT', reason: 'check the register', by: officer(1).sub });
    expect((await get(centre, `/batches/${batchId}`)).body).toMatchObject({
      status: 'RETURNED',
      lastReason: 'check the register',
    });

    await publish(state, courseId, { minAttendancePct: 75, minMarks: 45 }).expect(201);
    const again = (await submit(centre, batchId).expect(200)).body as BatchView;
    expect(again).toMatchObject({ status: 'SUBMITTED', ruleVersion: 2 });
    expect(ineligible(again)).toHaveLength(10);
    const sent = await events('BatchSubmitted', batchId);
    expect(sent.map((e) => [e.aggregateVersion, (e.payload as { ruleVersion: number }).ruleVersion])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it('IV-B3: every batch past draft names the submission it shows', async () => {
    const { centre, officer } = people();
    const created = (await upload(centre, await newCourse())).body as BatchView;
    const { batchId } = created;
    expect(created).not.toHaveProperty('submissionVersion');

    expect((await submit(centre, batchId).expect(200)).body.submissionVersion).toBe(1);
    await deliver('BatchReturned', batchId, 1, { batchId, stage: 'DISTRICT', reason: 'check it', by: officer(1).sub });
    expect((await get(centre, `/batches/${batchId}`)).body).toMatchObject({ status: 'RETURNED', submissionVersion: 1 });

    await submit(centre, batchId).expect(200);
    expect((await get(officer(1), `/batches/${batchId}`)).body.submissionVersion).toBe(2);
    expect((await get(officer(1), '/batches')).body).toContainEqual(expect.objectContaining({ batchId, submissionVersion: 2 }));
  });

  it('ignores a workflow event that is older than the one already applied', async () => {
    const { centre, officer } = people();
    const { batchId } = (await upload(centre, await newCourse())).body as BatchView;
    await submit(centre, batchId).expect(200);

    await deliver('BatchReturned', batchId, 2, { batchId, stage: 'STATE', reason: 'wrong course', by: 'x' });
    await deliver('BatchDistrictApproved', batchId, 1, { batchId, approverIds: [officer(1).sub, officer(2).sub] });

    expect((await get(centre, `/batches/${batchId}`)).body).toMatchObject({ status: 'RETURNED', lastReason: 'wrong course' });
  });

  it('lets the state office find a batch after approving it, and never a draft', async () => {
    const { centre, state, officer } = people();
    const courseId = await newCourse();
    const draft = (await upload(centre, courseId)).body as BatchView;
    const { batchId } = (await upload(centre, courseId)).body as BatchView;
    await submit(centre, batchId).expect(200);
    await deliver('BatchDistrictApproved', batchId, 1, { batchId, approverIds: [officer(1).sub, officer(2).sub] });
    await deliver('BatchApproved', batchId, 2, {
      batchId,
      submissionVersion: 1,
      districtApproverIds: [officer(1).sub, officer(2).sub],
      stateApproverId: state.sub,
    });

    const listed = (await get(state, '/batches').expect(200)).body as BatchView[];
    expect(listed.find((b) => b.batchId === batchId)).toMatchObject({ status: 'STATE_APPROVED' });
    expect(listed.map((b) => b.batchId)).not.toContain(draft.batchId);
  });

  it('keeps batches from other centres, districts and roles', async () => {
    const mine = people();
    const other = people();
    const courseId = await newCourse();
    const { batchId } = (await upload(mine.centre, courseId)).body as BatchView;
    const path = `/batches/${batchId}`;

    await get(other.centre, path).expect(403);
    await submit(other.centre, batchId).expect(403);
    await get(mine.officer(1), path).expect(403); // still a draft
    await get(mine.state, path).expect(403);
    await submit(mine.centre, batchId).expect(200);
    await get(mine.officer(1), path).expect(200);
    await get(mine.state, path).expect(200);
    await get(mine.officer(1, other.district), path).expect(403);
    await get({ ...mine.centre, role: 'QUALITY_REVIEWER' }, path).expect(403);

    const listed = async (user: JwtClaims) => ((await get(user, '/batches?mine=1')).body as BatchView[]).map((b) => b.batchId);
    expect(await listed(mine.centre)).toEqual([batchId]);
    expect(await listed(mine.officer(1))).toEqual([batchId]);
    expect(await listed(other.centre)).toEqual([]);
    expect(await listed(other.officer(1))).toEqual([]);

    await request(app).get(path).expect(401);
    await submit(mine.officer(1), batchId).expect(403);
    await upload(mine.officer(1), courseId).expect(403);
    await publish(mine.centre, courseId, { minAttendancePct: 0, minMarks: 0 }).expect(403);
  });

  it('answers bad requests in the contract shape', async () => {
    const { centre, state } = people();
    const courseId = await newCourse();
    const post = () => request(app).post('/batches').set('authorization', bearer(centre));

    const noFile = await post().field('courseId', courseId);
    expect(noFile.status).toBe(422);
    expect(noFile.body.error.details[0]).toMatchObject({ field: 'file' });
    const tooBig = await upload(centre, courseId, Buffer.alloc(1024 * 1024 + 1, 'a'));
    expect(tooBig.status).toBe(422);
    expect(tooBig.body.error.details[0].message).toContain('1 MB');
    await post().attach('file', sampleSheet('batch-75-valid.csv'), 'b.csv').expect(422);
    await upload(centre, 'NO-SUCH-COURSE').expect(404);
    await get(centre, '/batches/not-an-id').expect(404);
    await get(centre, `/batches/${randomUUID()}`).expect(404);
    await publish(state, 'NO-SUCH-COURSE', { minAttendancePct: 1, minMarks: 1 }).expect(404);
    await publish(state, courseId, { minAttendancePct: 101, minMarks: 1 }).expect(422);
  });

  it('numbers rule versions without gaps or repeats when published at the same time', async () => {
    const { state } = people();
    const courseId = await newCourse();

    const responses = await Promise.all(
      [41, 42, 43, 44, 45].map((minMarks) => publish(state, courseId, { minAttendancePct: 75, minMarks })),
    );

    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(responses.map((r) => r.body.version).sort()).toEqual([2, 3, 4, 5, 6]);
  });

  it('refuses to change or delete a rule version', async () => {
    const courseId = await newCourse();
    const refused = { cause: expect.objectContaining({ message: 'rule_versions is append-only' }) };
    await expect(
      connection.db.update(ruleVersions).set({ minMarks: 0 }).where(eq(ruleVersions.courseId, courseId)),
    ).rejects.toMatchObject(refused);
    await expect(connection.db.delete(ruleVersions).where(eq(ruleVersions.courseId, courseId))).rejects.toMatchObject(
      refused,
    );
  });
});
