// Batch and workflow together, with their real relays and consumers on a real Redis Stream.
// Skipped unless DIVA_INTEGRATION=1. Runs of this test take turns (a database lock), so two test runs
// can't take each other's events. A dev copy of these two services takes no lock: stop it first if it
// uses the same database and Redis index.
import { randomUUID } from 'node:crypto';
import { EVENT_SCHEMAS, STREAMS, type BatchView, type Envelope, type QueueItem } from '@diva/contracts';
import { consume, createDb, getRedis, startRelay, type EventHandlers } from '@diva/platform';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBatchApp } from '../../batch/src/app';
import { addCourse } from '../../batch/src/batches';
import { workflowHandlers } from '../../batch/src/consumers';
import { migrateBatch } from '../../batch/src/db/migrate';
import { bearer, integration, people, sampleSheet, useTestDatabase } from '../../batch/test/support';
import { createWorkflowApp } from '../src/app';
import { batchHandlers } from '../src/consumers';
import { migrateWorkflow } from '../src/db/migrate';

async function until<T>(what: string, check: () => Promise<T | undefined | false>, timeoutMs = 20_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}. Is another batch or workflow process using this database?`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe.skipIf(!integration)('batch and workflow across the Redis stream', () => {
  /** What THIS process's consumers handled: proves the events did not arrive some other way. */
  const handled: string[] = [];
  const stoppers: { stop(): Promise<void> }[] = [];
  let batch: ReturnType<typeof createDb>;
  let workflow: ReturnType<typeof createDb>;
  let batchApp: ReturnType<typeof createBatchApp>;
  let workflowApp: ReturnType<typeof createWorkflowApp>;
  /** Holds this run's turn: the lock lasts as long as the connection. */
  let turn: PoolClient | undefined;

  const recording = (service: string, handlers: EventHandlers): EventHandlers =>
    Object.fromEntries(
      Object.entries(handlers).map(([type, handler]) => [
        type,
        async (tx: never, event: Envelope) => {
          await (handler as (t: never, e: Envelope) => Promise<void>)(tx, event);
          handled.push(`${service} ${event.type} v${event.aggregate_version} ${event.aggregate_id}`);
        },
      ]),
    );

  beforeAll(async () => {
    useTestDatabase();
    // Always paired with that database, never the Redis index of the demo stack.
    process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/2';
    batch = createDb('batch');
    workflow = createDb('workflow');
    await migrateBatch(batch);
    await migrateWorkflow(workflow);
    batchApp = createBatchApp(batch.db);
    workflowApp = createWorkflowApp(workflow.db);
    turn = await batch.pool.connect();
    // Waits here while another run of this test is using the database.
    await turn.query("SELECT pg_advisory_lock(hashtext('diva.test.stream'))");
    const quick = { retryMs: 200, blockMs: 100 };
    stoppers.push(
      startRelay({ db: batch.db, service: 'batch', pollMs: 20 }),
      startRelay({ db: workflow.db, service: 'workflow', pollMs: 20 }),
      consume({ db: batch.db, service: 'batch', handlers: recording('batch', workflowHandlers), ...quick }),
      consume({ db: workflow.db, service: 'workflow', handlers: recording('workflow', batchHandlers), ...quick }),
    );
  }, 120_000);

  afterAll(async () => {
    await Promise.all(stoppers.map((s) => s.stop()));
    // Only now, with relays and consumers stopped, may the next run start.
    turn?.release(true);
    await batch?.pool.end();
    await workflow?.pool.end();
    await getRedis().quit();
  });

  /** Envelopes about one batch, as they sit in a producer's stream. */
  async function onStream(stream: string, batchId: string): Promise<Envelope[]> {
    const entries = await getRedis().xrevrange(stream, '+', '-', 'COUNT', 2000);
    return entries
      .map(([, fields]) => JSON.parse(fields[1]!) as Envelope)
      .filter((e) => e.aggregate_id === batchId)
      .reverse();
  }

  it('upload to state approval: return, resubmit, approve, and the batch status follows each decision', async () => {
    const who = people();
    const courseId = `TEST-${randomUUID().slice(0, 8)}`;
    await addCourse(batch.db, { courseId, name: 'Test course', rules: { minAttendancePct: 75, minMarks: 40 } }, 'test');
    const as = (user: Parameters<typeof bearer>[0]) => ({ authorization: bearer(user) });

    const created = await request(batchApp)
      .post('/batches')
      .set(as(who.centre))
      .field('courseId', courseId)
      .attach('file', sampleSheet('batch-75-valid.csv'), 'batch.csv')
      .expect(201);
    const { batchId } = created.body as BatchView;
    const submit = () => request(batchApp).post(`/batches/${batchId}/submit`).set(as(who.centre)).expect(200);
    const decide = (user: Parameters<typeof bearer>[0], action = 'approve', reason?: string) =>
      request(workflowApp)
        .post(`/batches/${batchId}/decision`)
        .set(as(user))
        .send({ action, ...(reason ? { reason } : {}) })
        .expect(200);
    const queued = (submissions: number) =>
      until(`submission ${submissions} in the queue`, async () => {
        if (!handled.includes(`workflow BatchSubmitted v${submissions} ${batchId}`)) return false;
        const queue = (await request(workflowApp).get('/queue').set(as(who.officer(1)))).body as QueueItem[];
        return queue.find((q) => q.batchId === batchId);
      });
    const batchBecomes = (status: BatchView['status']) =>
      until(`batch status ${status}`, async () => {
        const view = (await request(batchApp).get(`/batches/${batchId}`).set(as(who.centre))).body as BatchView;
        return view.status === status && view;
      });

    await submit();
    expect(await queued(1)).toMatchObject({ candidates: 75, eligible: 68, votes: 0 });
    await decide(who.officer(1), 'return', 'attendance register missing');
    expect(await batchBecomes('RETURNED')).toMatchObject({ lastReason: 'attendance register missing' });

    await submit();
    await queued(2);
    await Promise.all([decide(who.officer(1)), decide(who.officer(2))]);
    await batchBecomes('DISTRICT_APPROVED');
    await decide(who.state);
    await batchBecomes('STATE_APPROVED');

    expect(handled.filter((h) => h.endsWith(batchId))).toEqual(
      [
        'workflow BatchSubmitted v1',
        'batch BatchReturned v1',
        'workflow BatchSubmitted v2',
        'batch BatchDistrictApproved v2',
        'batch BatchApproved v3',
      ].map((line) => `${line} ${batchId}`),
    );

    const submissions = await onStream(STREAMS.batch, batchId);
    const decisions = await onStream(STREAMS.workflow, batchId);
    expect(decisions.map((e) => e.type)).toEqual(['BatchReturned', 'BatchDistrictApproved', 'BatchApproved']);
    const approved = EVENT_SCHEMAS.BatchApproved.parse(decisions[2]!.payload);
    // The approval names the aggregate_version of exactly the BatchSubmitted that was approved.
    expect(submissions.map((e) => [e.type, e.aggregate_version])).toEqual([
      ['BatchSubmitted', 1],
      ['BatchSubmitted', 2],
    ]);
    expect(approved.submissionVersion).toBe(submissions[1]!.aggregate_version);
  }, 60_000);
});
