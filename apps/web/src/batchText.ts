// The words shown for the services' states, and the one piece of reading the app does on the audit history.
import type { AuditEntry, BatchStatus, BatchView, CertificateView } from '@diva/contracts';
// The constants file alone: the package root would also pull the event schemas and zod into the browser.
import { LIMITS } from '@diva/contracts/src/config';

export const BATCH_STATUS: Record<BatchStatus, string> = {
  DRAFT: 'Draft, not submitted',
  SUBMITTED: 'Waiting for district officers',
  RETURNED: 'Returned to the centre',
  REJECTED: 'Rejected',
  DISTRICT_APPROVED: 'Waiting for the state office',
  STATE_APPROVED: 'Approved by the state office',
};

export const DELIVERY: Record<CertificateView['delivery'], string> = {
  PENDING: 'Not sent yet',
  DELIVERED_WHATSAPP: 'Sent by WhatsApp',
  DELIVERED_SMS: 'Sent by SMS',
  FAILED: 'Delivery failed',
};

export function deliveryText({ status, delivery }: Pick<CertificateView, 'status' | 'delivery'>): string {
  // Nothing more will be sent for a certificate that is no longer valid.
  if (delivery === 'PENDING' && status !== 'VALID') return status === 'REPLACED' ? 'Not sent (replaced)' : 'Not sent (cancelled)';
  return DELIVERY[delivery] ?? delivery;
}

export const eligibleCount = (batch: BatchView) => `${batch.candidates.filter((c) => c.eligible).length} of ${batch.candidates.length}`;

export const votesText = (votes: number) => `${votes} of ${LIMITS.districtQuorum} district officers approved`;

/** Whether this officer's approval is on the submission that is open now (a return or reject starts afresh). */
export function approvedThisSubmission(history: AuditEntry[], officerId: string, stage: string) {
  let approved = false;
  for (const entry of history) {
    if (entry.action === 'return' || entry.action === 'reject') approved = false;
    else if (entry.action === 'approve' && entry.actorId === officerId && entry.stage === stage) approved = true;
  }
  return approved;
}
