// Delivers one certificate and records the outcome. The database is the source of truth: a job may run twice.
import { and, eq, sql } from 'drizzle-orm';
import { log, writeEvent, type Db } from '@diva/platform';
import { certificates } from '../db/schema';
import { candidateLink } from '../domain/download';
import { attemptDelivery, DELIVERY_POLICY, type Channel, type Send } from './policy';

export type DeliveryDeps = { db: Db; send: Send; webUrl: string; maxAttempts?: number };
export type DeliveryOutcome = 'delivered' | 'failed' | 'skipped';

export class RetryDelivery extends Error {}

export async function deliverCertificate(deps: DeliveryDeps, certificateId: string): Promise<DeliveryOutcome> {
  const { db } = deps;
  const maxAttempts = deps.maxAttempts ?? DELIVERY_POLICY.attempts;
  const pending = and(eq(certificates.certificateId, certificateId), eq(certificates.deliveryState, 'PENDING'));

  // Claim an attempt. Nothing to do when delivered, failed for good, cancelled or replaced.
  const [cert] = await db
    .update(certificates)
    .set({ deliveryAttempts: sql`${certificates.deliveryAttempts} + 1` })
    .where(and(pending, eq(certificates.status, 'VALID')))
    .returning();
  if (!cert) return 'skipped';
  const attempts = cert.deliveryAttempts;

  const result = await attemptDelivery(
    deps.send,
    {
      to: cert.phone,
      certificateNumber: cert.certificateNumber,
      link: candidateLink(deps.webUrl, cert.certificateNumber, cert.downloadToken),
      idempotencyKey: certificateId,
    },
    async (channel: Channel) => {
      await db.update(certificates).set({ deliveryInflight: channel }).where(pending);
    },
    cert.deliveryInflight,
    attempts >= maxAttempts,
  );

  if (!result.ok && attempts < maxAttempts) {
    await db
      .update(certificates)
      .set({ deliveryInflight: result.unresolved ?? null, deliveryError: result.error })
      .where(pending);
    throw new RetryDelivery(result.error);
  }

  // Final: record the state and announce it in one transaction; only the first writer announces.
  return db.transaction(async (tx): Promise<DeliveryOutcome> => {
    const [row] = await tx
      .update(certificates)
      .set({
        deliveryState: result.ok ? (result.channel === 'whatsapp' ? 'DELIVERED_WHATSAPP' : 'DELIVERED_SMS') : 'FAILED',
        deliveryInflight: null,
        deliveryError: result.ok ? null : result.error,
        version: sql`${certificates.version} + 1`,
      })
      .where(pending)
      .returning();
    if (!row) return 'skipped';
    const common = { aggregateId: certificateId, aggregateVersion: row.version, correlationId: row.correlationId };
    if (result.ok) {
      await writeEvent(tx, { ...common, type: 'CertificateDelivered', payload: { certificateId, channel: result.channel, attempts } });
      return 'delivered';
    }
    await writeEvent(tx, { ...common, type: 'CertificateDeliveryFailed', payload: { certificateId, attempts, lastError: result.error } });
    log('issuance').error('delivery failed for good', { certificateId, attempts, error: result.error });
    return 'failed';
  });
}
