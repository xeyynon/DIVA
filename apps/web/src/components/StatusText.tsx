import type { BatchStatus } from '@diva/contracts';
import { BATCH_STATUS } from '../batchText';

/** Words carry the state; colour is added only where someone has to act or the batch is finished. */
export function StatusText({ status }: { status: BatchStatus }) {
  const tone = status === 'RETURNED' || status === 'REJECTED' ? 'status-bad' : status === 'STATE_APPROVED' ? 'status-ok' : '';
  return <strong className={tone}>{BATCH_STATUS[status] ?? status}</strong>;
}
