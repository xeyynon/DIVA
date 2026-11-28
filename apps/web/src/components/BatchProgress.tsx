import type { BatchStatus } from '@diva/contracts';
// The constants file alone: the package root would also pull the event schemas and zod into the browser.
import { LIMITS } from '@diva/contracts/src/config';
import '../styles/dashboard.css';
import { StatusMark, type Mark } from './StatusMark';

type Props = {
  status: BatchStatus;
  /** District approvals so far. Only officers are told; without it no number is shown. */
  votes?: number;
  quorum?: number;
  /** Certificates the issuance service lists for this batch, when the caller has asked it. */
  certificates?: number;
  eligible?: number;
};

type Step = { name: string; detail: string; mark: Mark; current?: boolean };

const NAMES = ['Uploaded', 'Submitted', 'District approval', 'State approval', 'Certificates issued'] as const;

const done = (name: string, detail: string): Step => ({ name, detail, mark: 'done' });
const now = (name: string, detail: string): Step => ({ name, detail, mark: 'progress', current: true });
const later = (name: string, detail = 'Not started'): Step => ({ name, detail, mark: 'todo' });

// Issuance writes all of a batch's certificates in one transaction, so any certificate means it has finished.
// It skips only a candidate who already holds a valid certificate for the course; a replacement adds one.
function certificateStep({ certificates, eligible }: Props): Step {
  const name = NAMES[4];
  if (eligible === 0) return later(name, 'No eligible candidates');
  // Without a count nothing is claimed, neither finished nor in progress.
  if (certificates === undefined) return later(name, 'Count not available');
  if (certificates === 0) return now(name, 'None listed. Still being issued, or already held for this course.');
  if (eligible === undefined) return done(name, `${certificates} issued`);
  const counts = `${certificates} issued, ${eligible} eligible`;
  if (certificates < eligible) return done(name, `${counts}. The others already held one for this course.`);
  if (certificates > eligible) return done(name, `${counts}. Includes replacements.`);
  return done(name, counts);
}

function stepsFor(props: Props): Step[] {
  const { status, votes, quorum = LIMITS.districtQuorum } = props;
  const [uploaded, submitted, district, state, certificates] = NAMES;
  const first = done(uploaded, 'Sheet accepted');
  switch (status) {
    case 'DRAFT':
      return [first, { name: submitted, detail: 'Not submitted yet', mark: 'draft', current: true }, later(district), later(state), later(certificates)];
    case 'SUBMITTED':
      return [
        first,
        done(submitted, 'Sent for approval'),
        now(district, votes === undefined ? 'Waiting for officers' : `${votes} of ${quorum} approved`),
        later(state),
        later(certificates),
      ];
    case 'DISTRICT_APPROVED':
      return [first, done(submitted, 'Sent for approval'), done(district, 'Approved'), now(state, 'Waiting for the state office'), later(certificates)];
    case 'STATE_APPROVED':
      return [first, done(submitted, 'Sent for approval'), done(district, 'Approved'), done(state, 'Approved'), certificateStep(props)];
    // The batch doesn't say which stage returned or rejected it, so the later steps claim nothing about it.
    case 'RETURNED':
      return [
        first,
        { name: 'Returned', detail: 'Back with the training centre. Approval starts again on resubmit.', mark: 'warn', current: true },
        later(district, 'On hold'),
        later(state, 'On hold'),
        later(certificates, 'On hold'),
      ];
    case 'REJECTED':
      return [
        first,
        { name: 'Rejected', detail: 'Stopped for good. This batch cannot be resubmitted.', mark: 'blocked', current: true },
        later(district, 'Closed'),
        later(state, 'Closed'),
        later(certificates, 'None'),
      ];
  }
}

/** Where a batch is on its way from upload to certificates. */
export function BatchProgress(props: Props) {
  return (
    <ol className="batch-progress" aria-label="Batch progress">
      {stepsFor(props).map((step) => (
        <li key={step.name} className={`batch-progress-${step.mark}`} aria-current={step.current ? 'step' : undefined}>
          <StatusMark mark={step.mark} />
          <strong>{step.name}</strong>
          <span>{step.detail}</span>
        </li>
      ))}
    </ol>
  );
}
