// Applies issuance events to cert_status. Order does not matter:
//  - the signed credential is a fixed fact, filled in whenever CertificateIssued arrives;
//  - the status only moves to a newer aggregate_version, so a late CertificateIssued never revives a
//    cancelled or replaced certificate.
// Applying an event twice changes nothing, which is what lets rebuild.ts replay the stream.
import { sql } from 'drizzle-orm';
import type { Envelope, EventPayload } from '@diva/contracts';
import type { EventHandlers, Tx } from '@diva/platform';
import { certStatus } from './db/schema';
import { queueWebhooksFor } from './webhooks/outgoing';

type Meta = Pick<Envelope, 'aggregate_version' | 'occurred_at'>;

export async function applyIssued(tx: Tx, p: EventPayload<'CertificateIssued'>, meta: Meta) {
  await tx
    .insert(certStatus)
    .values({
      certificateNumber: p.certificateNumber,
      certificateId: p.certificateId,
      status: 'VALID',
      statusVersion: meta.aggregate_version,
      statusAt: new Date(meta.occurred_at),
      credentialJws: p.credentialJws,
    })
    .onConflictDoUpdate({ target: certStatus.certificateNumber, set: { credentialJws: p.credentialJws } });
  // If a cancellation overtook this event, partners may have to be told now.
  await queueWebhooksFor(tx, p.certificateNumber);
}

async function applyFinal(
  tx: Tx,
  input: { certificateNumber: string; certificateId: string; status: 'CANCELLED' | 'REPLACED'; replacedBy?: string },
  meta: Meta,
) {
  const change = {
    status: input.status,
    statusVersion: meta.aggregate_version,
    statusAt: new Date(meta.occurred_at),
    replacedBy: input.replacedBy ?? null,
  };
  await tx
    .insert(certStatus)
    .values({ certificateNumber: input.certificateNumber, certificateId: input.certificateId, ...change })
    .onConflictDoUpdate({
      target: certStatus.certificateNumber,
      set: change,
      setWhere: sql`${certStatus.statusVersion} < ${meta.aggregate_version}`,
    });
  await queueWebhooksFor(tx, input.certificateNumber);
}

export const applyCancelled = (tx: Tx, p: EventPayload<'CertificateCancelled'>, meta: Meta) =>
  applyFinal(tx, { certificateNumber: p.certificateNumber, certificateId: p.certificateId, status: 'CANCELLED' }, meta);

export const applyReplaced = (tx: Tx, p: EventPayload<'CertificateReplaced'>, meta: Meta) =>
  applyFinal(
    tx,
    { certificateNumber: p.certificateNumber, certificateId: p.certificateId, status: 'REPLACED', replacedBy: p.replacedByNumber },
    meta,
  );

export const verificationHandlers: EventHandlers = {
  CertificateIssued: (tx, e) => applyIssued(tx, e.payload, e),
  CertificateCancelled: (tx, e) => applyCancelled(tx, e.payload, e),
  CertificateReplaced: (tx, e) => applyReplaced(tx, e.payload, e),
};
