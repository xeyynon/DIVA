// BullMQ around deliverCertificate. A sweeper turns PENDING rows into jobs, so nothing is lost if the process
// dies between issuing and queueing, or if Redis is emptied. jobId = certificateId: one live job per certificate.
import { Queue, Worker } from 'bullmq';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { QUEUES } from '@diva/contracts';
import { getRedis, log, type Db } from '@diva/platform';
import { certificates } from '../db/schema';
import { deliverCertificate, RetryDelivery, type DeliveryDeps } from './deliver';
import { DELIVERY_POLICY } from './policy';

export type DeliveryWorkerOptions = DeliveryDeps & {
  /** Tests shorten these. */
  sweepMs?: number;
  requeueAfterMs?: number;
  baseDelayMs?: number;
  concurrency?: number;
  lockMs?: number;
  queueName?: string;
};

export async function sweepDeliveries(db: Db, queue: Queue, baseDelayMs: number, maxAttempts: number, requeueAfterMs: number) {
  const due = await db
    .select({ id: certificates.certificateId })
    .from(certificates)
    .where(
      and(
        eq(certificates.deliveryState, 'PENDING'),
        eq(certificates.status, 'VALID'),
        or(
          isNull(certificates.deliveryQueuedAt),
          lt(certificates.deliveryQueuedAt, sql`now() - make_interval(secs => ${requeueAfterMs / 1000})`),
        ),
      ),
    )
    .orderBy(sql`${certificates.deliveryQueuedAt} ASC NULLS FIRST`)
    .limit(500);
  if (due.length === 0) return 0;
  await queue.addBulk(
    due.map(({ id }) => ({
      name: 'deliver',
      data: { certificateId: id },
      // Adding an id that is already queued does nothing. Finished jobs are removed; the row keeps the result.
      opts: {
        jobId: id,
        attempts: maxAttempts,
        backoff: { type: 'exponential', delay: baseDelayMs },
        removeOnComplete: true,
        removeOnFail: true,
      },
    })),
  );
  await db
    .update(certificates)
    .set({ deliveryQueuedAt: sql`now()` })
    .where(inArray(certificates.certificateId, due.map((d) => d.id)));
  return due.length;
}

export function startDeliveryWorker(options: DeliveryWorkerOptions) {
  const {
    sweepMs = 1_000,
    requeueAfterMs = 60_000,
    baseDelayMs = DELIVERY_POLICY.baseDelayMs,
    concurrency = DELIVERY_POLICY.concurrency,
    maxAttempts = DELIVERY_POLICY.attempts,
    lockMs = 30_000,
    queueName = QUEUES.delivery,
  } = options;
  const logger = log('issuance');
  const queueConnection = getRedis().duplicate({ maxRetriesPerRequest: null });
  const workerConnection = getRedis().duplicate({ maxRetriesPerRequest: null });
  const queue = new Queue(queueName, { connection: queueConnection });
  const worker = new Worker<{ certificateId: string }>(
    queueName,
    async (job) => deliverCertificate({ ...options, maxAttempts }, job.data.certificateId),
    // A job whose worker was killed returns to the queue once its lock expires; allow that more than once.
    { connection: workerConnection, concurrency, lockDuration: lockMs, stalledInterval: lockMs, maxStalledCount: 10 },
  );
  worker.on('failed', (job, err) => {
    if (!(err instanceof RetryDelivery)) {
      logger.warn('delivery job failed', { certificateId: job?.data.certificateId, error: err.message });
    }
  });
  worker.on('error', (err) => logger.warn('delivery worker error', { error: err.message }));
  queue.on('error', (err) => logger.warn('delivery queue error', { error: err.message }));

  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let sweeping: Promise<unknown> = Promise.resolve();
  const tick = () => {
    sweeping = sweepDeliveries(options.db, queue, baseDelayMs, maxAttempts, requeueAfterMs)
      .catch((err: Error) => logger.warn('delivery sweep failed, will retry', { error: err.message }))
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, sweepMs);
      });
  };
  tick();

  return {
    queue,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await sweeping;
      await worker.close();
      await queue.close();
      queueConnection.disconnect();
      workerConnection.disconnect();
    },
  };
}
