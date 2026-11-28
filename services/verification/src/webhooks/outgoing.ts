// Which partners must be told, and sending it. webhook_deliveries is the source of truth: rows are written in
// the same transaction as the status change; a sweeper turns PENDING rows into BullMQ jobs until a 2xx. After
// WEBHOOK_RETRY.attempts failures the row is FAILED: it is kept and can be re-queued.
import { Queue, Worker } from 'bullmq';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { HEADERS, QUEUES, type PartnerWebhook } from '@diva/contracts';
import { getRedis, log, type Db, type Tx } from '@diva/platform';
import { partners, webhookDeliveries } from '../db/schema';
import { WEBHOOK_RETRY, webhookBackoffMs } from '../domain/partner-policy';
import { buildSignedRequest } from '../domain/webhook-signature';

function insertNotices(filter: ReturnType<typeof sql>) {
  return sql`
    INSERT INTO verification.webhook_deliveries
      (webhook_id, partner_id, certificate_number, type, replaced_by, occurred_at, status)
    SELECT gen_random_uuid(), pc.partner_id, cs.certificate_number,
           CASE cs.status WHEN 'CANCELLED' THEN 'CertificateCancelled' ELSE 'CertificateReplaced' END,
           cs.replaced_by, cs.status_at, 'PENDING'
    FROM verification.partner_checks pc
    JOIN verification.cert_status cs ON cs.certificate_number = pc.certificate_number
    WHERE cs.status IN ('CANCELLED', 'REPLACED') AND pc.saw_not_final AND ${filter}
    ON CONFLICT (partner_id, certificate_number, type) DO NOTHING`;
}

/** Call in the transaction that changed this certificate's status. */
export async function queueWebhooksFor(tx: Tx, certificateNumber: string): Promise<void> {
  await tx.execute(insertNotices(sql`cs.certificate_number = ${certificateNumber}`));
}

/** Catches a partner check that was being recorded while the status changed. */
export async function reconcileRecentChecks(db: Db, windowSeconds = 600): Promise<void> {
  await db.execute(insertNotices(sql`pc.last_checked_at > now() - make_interval(secs => ${windowSeconds})`));
}

export type WebhookWorkerOptions = {
  db: Db;
  /** Tests shorten these. */
  sweepMs?: number;
  requeueAfterMs?: number;
  backoffMs?: (attemptsMade: number) => number;
  timeoutMs?: number;
  maxAttempts?: number;
  lockMs?: number;
  queueName?: string;
};

class RetryWebhook extends Error {}

export async function sendWebhook(
  db: Db,
  webhookId: string,
  timeoutMs: number = WEBHOOK_RETRY.timeoutMs,
  maxAttempts: number = WEBHOOK_RETRY.attempts,
): Promise<'delivered' | 'failed' | 'skipped'> {
  const [job] = await db
    .select({ delivery: webhookDeliveries, url: partners.webhookUrl, secret: partners.webhookSecret })
    .from(webhookDeliveries)
    .innerJoin(partners, eq(partners.partnerId, webhookDeliveries.partnerId))
    .where(and(eq(webhookDeliveries.webhookId, webhookId), eq(webhookDeliveries.status, 'PENDING')));
  if (!job) return 'skipped';
  const d = job.delivery;
  const body: PartnerWebhook = {
    webhookId: d.webhookId,
    type: d.type,
    certificateNumber: d.certificateNumber,
    ...(d.replacedBy ? { replacedBy: d.replacedBy } : {}),
    occurredAt: d.occurredAt.toISOString(),
  };
  const signed = buildSignedRequest(job.secret, body, Math.floor(Date.now() / 1000));
  let error: string | undefined;
  try {
    const res = await fetch(job.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HEADERS.signature]: signed.signature,
        [HEADERS.timestamp]: String(signed.timestamp),
      },
      body: signed.rawBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.arrayBuffer().catch(() => undefined);
    if (!res.ok) error = `partner answered ${res.status}`;
  } catch (err) {
    error = (err as Error).name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : 'partner unreachable';
  }
  const attempts = d.attempts + 1;
  const status = !error ? 'DELIVERED' : attempts >= maxAttempts ? 'FAILED' : 'PENDING';
  await db
    .update(webhookDeliveries)
    .set({ attempts, status, lastError: error ?? null, ...(error ? {} : { deliveredAt: sql`now()` }) })
    .where(and(eq(webhookDeliveries.webhookId, webhookId), eq(webhookDeliveries.status, 'PENDING')));
  if (status === 'PENDING') throw new RetryWebhook(error);
  if (status === 'FAILED') {
    log('verification').error('partner webhook given up; the row is kept and can be re-queued', { webhookId, attempts, error });
    return 'failed';
  }
  return 'delivered';
}

/** Gives FAILED notices (all of them, or one partner's) a fresh set of attempts. Returns how many. */
export async function requeueFailedWebhooks(db: Db, partnerId?: string): Promise<number> {
  const rows = await db
    .update(webhookDeliveries)
    .set({ status: 'PENDING', attempts: 0, queuedAt: null })
    .where(and(eq(webhookDeliveries.status, 'FAILED'), partnerId ? eq(webhookDeliveries.partnerId, partnerId) : undefined))
    .returning({ id: webhookDeliveries.webhookId });
  return rows.length;
}

export async function sweepWebhooks(db: Db, queue: Queue, requeueAfterMs: number, maxAttempts: number = WEBHOOK_RETRY.attempts) {
  const due = await db
    .select({ id: webhookDeliveries.webhookId, attempts: webhookDeliveries.attempts })
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.status, 'PENDING'),
        or(
          isNull(webhookDeliveries.queuedAt),
          lt(webhookDeliveries.queuedAt, sql`now() - make_interval(secs => ${requeueAfterMs / 1000})`),
        ),
      ),
    )
    .orderBy(sql`${webhookDeliveries.queuedAt} ASC NULLS FIRST`)
    .limit(500);
  if (due.length === 0) return 0;
  await queue.addBulk(
    due.map(({ id, attempts }) => ({
      name: 'webhook',
      data: { webhookId: id },
      opts: {
        jobId: id,
        attempts: Math.max(1, maxAttempts - attempts), // what is left of the row's allowance
        backoff: { type: 'custom' },
        removeOnComplete: true,
        removeOnFail: true,
      },
    })),
  );
  await db
    .update(webhookDeliveries)
    .set({ queuedAt: sql`now()` })
    .where(inArray(webhookDeliveries.webhookId, due.map((d) => d.id)));
  return due.length;
}

export function startWebhookWorker(options: WebhookWorkerOptions) {
  const {
    db,
    sweepMs = 1_000,
    requeueAfterMs = WEBHOOK_RETRY.maxDelayMs,
    backoffMs = webhookBackoffMs,
    timeoutMs = WEBHOOK_RETRY.timeoutMs,
    maxAttempts = WEBHOOK_RETRY.attempts,
    lockMs = 30_000,
    queueName = QUEUES.partnerWebhooks,
  } = options;
  const logger = log('verification');
  const queueConnection = getRedis().duplicate({ maxRetriesPerRequest: null });
  const workerConnection = getRedis().duplicate({ maxRetriesPerRequest: null });
  const queue = new Queue(queueName, { connection: queueConnection });
  const worker = new Worker<{ webhookId: string }>(queueName, async (job) => sendWebhook(db, job.data.webhookId, timeoutMs, maxAttempts), {
    connection: workerConnection,
    concurrency: 10,
    lockDuration: lockMs,
    stalledInterval: lockMs,
    maxStalledCount: 10,
    settings: { backoffStrategy: (attemptsMade: number) => backoffMs(attemptsMade) },
  });
  worker.on('failed', (job, err) =>
    logger.warn('partner webhook not delivered yet', { webhookId: job?.data.webhookId, error: err.message }),
  );
  worker.on('error', (err) => logger.warn('webhook worker error', { error: err.message }));
  queue.on('error', (err) => logger.warn('webhook queue error', { error: err.message }));

  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let sweeping: Promise<unknown> = Promise.resolve();
  const tick = () => {
    sweeping = reconcileRecentChecks(db)
      .then(() => sweepWebhooks(db, queue, requeueAfterMs, maxAttempts))
      .catch((err: Error) => logger.warn('webhook sweep failed, will retry', { error: err.message }))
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
