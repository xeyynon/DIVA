import type { BatchStatus } from '@diva/contracts';
import { approvalSteps } from '../batchText';
import { StatusMark } from './StatusMark';

/** Where this batch stands between the centre and the state office. Nothing is shown for a rejected batch. */
export function ApprovalPath({ status, votes }: { status: BatchStatus; votes?: number }) {
  const steps = approvalSteps(status, votes);
  if (steps.length === 0) return null;
  return (
    <ol className="path" aria-label="Approval path">
      {steps.map((step) => (
        <li key={step.who} className={`path-${step.mark}`} aria-current={step.current ? 'step' : undefined}>
          <StatusMark mark={step.mark} />
          <div>
            <strong>{step.who}</strong>
            <span>{step.detail}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}
