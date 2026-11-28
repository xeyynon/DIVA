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

type Step = { who: string; detail: string; mark: 'done' | 'progress' | 'todo' | 'draft' | 'warn'; current?: boolean };

/** The three approval stages for a status. `votes` is known only to officers; without it no number is shown. */
export function approvalSteps(status: BatchStatus, votes?: number): Step[] {
  if (status === 'REJECTED' || !(status in BATCH_STATUS)) return [];
  const atCentre = status === 'DRAFT' || status === 'RETURNED';
  const districtDone = status === 'DISTRICT_APPROVED' || status === 'STATE_APPROVED';
  return [
    status === 'DRAFT'
      ? { who: 'Training centre', detail: 'Not submitted yet', mark: 'draft', current: true }
      : status === 'RETURNED'
        ? { who: 'Training centre', detail: 'Returned for changes', mark: 'warn', current: true }
        : { who: 'Training centre', detail: 'Submitted', mark: 'done' },
    districtDone
      ? { who: 'District officers', detail: 'Approved', mark: 'done' }
      : atCentre
        ? { who: 'District officers', detail: 'Not started', mark: 'todo' }
        : { who: 'District officers', detail: votes === undefined ? 'Reviewing' : `${votes} of ${LIMITS.districtQuorum} approved`, mark: 'progress', current: true },
    status === 'STATE_APPROVED'
      ? { who: 'State office', detail: 'Approved', mark: 'done' }
      : status === 'DISTRICT_APPROVED'
        ? { who: 'State office', detail: 'Reviewing', mark: 'progress', current: true }
        : { who: 'State office', detail: 'Not started', mark: 'todo' },
  ];
}

export const eligibleCount =(batch: BatchView) => `${batch.candidates.filter((c) => c.eligible).length} of ${batch.candidates.length}`;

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
