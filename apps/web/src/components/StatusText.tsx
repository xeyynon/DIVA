import type { BatchStatus } from '@diva/contracts';
import { BATCH_STATUS } from '../batchText';
import { StatusMark, type Mark } from './StatusMark';

const MARKS: Record<BatchStatus, Mark> = {
  DRAFT: 'draft',
  SUBMITTED: 'progress',
  DISTRICT_APPROVED: 'progress',
  STATE_APPROVED: 'done',
  RETURNED: 'warn',
  REJECTED: 'blocked',
};

/** Shape and word carry the state; colour is added only where someone has to act or the batch is finished. */
export function StatusText({ status }: { status: BatchStatus }) {
  const tone = status === 'RETURNED' || status === 'REJECTED' ? 'status-bad' : status === 'STATE_APPROVED' ? 'status-ok' : '';
  return (
    <strong className={`state ${tone}`}>
      <StatusMark mark={MARKS[status] ?? 'todo'} />
      {BATCH_STATUS[status] ?? status}
    </strong>
  );
}
