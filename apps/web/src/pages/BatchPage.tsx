import type { BatchStatus, BatchView, JwtClaims, WorkflowView } from '@diva/contracts';
import { useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { api } from '../api';
import type { Decision } from '../api/client';
import { approvedThisSubmission, eligibleCount, votesText } from '../batchText';
import { Certificates } from '../components/Certificates';
import { DataTable } from '../components/DataTable';
import { DecisionPanel } from '../components/DecisionPanel';
import { Loaded, messageOf } from '../components/Loaded';
import { Page } from '../components/Page';
import { StatusText } from '../components/StatusText';
import { formatMoment } from '../format';
import { ROLE_HOME } from '../roles';
import { useSession } from '../session';
import { useRequest } from '../useRequest';

function Candidates({ batch }: { batch: BatchView }) {
  const [onlyRefused, setOnlyRefused] = useState(false);
  const refused = batch.candidates.filter((c) => !c.eligible);
  return (
    <>
      {refused.length > 0 && (
        <div className="actions filter" role="group" aria-label="Which candidates to show">
          <button type="button" className="button" aria-pressed={!onlyRefused} onClick={() => setOnlyRefused(false)}>
            All ({batch.candidates.length})
          </button>
          <button type="button" className="button" aria-pressed={onlyRefused} onClick={() => setOnlyRefused(true)}>
            Not eligible ({refused.length})
          </button>
        </div>
      )}
      <DataTable
        caption={`${eligibleCount(batch)} eligible under rule version ${batch.ruleVersion}`}
        rows={onlyRefused ? refused : batch.candidates}
        rowKey={(c) => c.candidateId}
        columns={[
          { header: 'Candidate', cell: (c) => <code>{c.candidateId}</code> },
          { header: 'Name', cell: (c) => c.fullName },
          { header: 'Result', cell: (c) => <strong className={c.eligible ? 'status-ok' : 'status-bad'}>{c.eligible ? 'Eligible' : 'Not eligible'}</strong> },
          { header: 'Why', cell: (c) => (c.reasons.length ? c.reasons.join('; ') : '—') },
        ]}
      />
    </>
  );
}

function SubmitBatch({ batch, onSubmitted }: { batch: BatchView; onSubmitted: () => void }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await api.submitBatch(batch.batchId);
      onSubmitted();
    } catch (cause) {
      setError(`Couldn't submit the batch. ${messageOf(cause)}`);
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="card panel">
      <p>
        {batch.status === 'RETURNED'
          ? 'Submitting again checks every candidate under the course rules in force now.'
          : 'Saved as a draft. District officers see it once you submit.'}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="button button-primary" aria-busy={busy} onClick={submit}>
        {busy ? 'Submitting…' : 'Submit for approval'}
      </button>
    </div>
  );
}

const AFTER: Record<BatchStatus, string> = {
  DRAFT: 'Saved.',
  SUBMITTED: '',
  DISTRICT_APPROVED: 'District approval is complete. The batch now waits for the state office.',
  STATE_APPROVED: 'Approved by the state office. Certificates are issued shortly and listed below.',
  RETURNED: 'Returned to the centre.',
  REJECTED: 'Rejected.',
};

function decidedText(view: WorkflowView, action: Decision['action']) {
  return action === 'approve' && view.status === 'SUBMITTED' ? `Approval recorded: ${votesText(view.votes.length)}.` : AFTER[view.status];
}

function Batch({ batchId, user }: { batchId: string; user: JwtClaims }) {
  const officer = user.role === 'DISTRICT_OFFICER' || user.role === 'STATE_OFFICER';
  const stage = user.role === 'STATE_OFFICER' ? 'STATE' : 'DISTRICT';
  const batch = useRequest(`batch:${batchId}`, () => api.batch(batchId));
  const courses = useRequest('courses', () => api.courses());
  // The workflow service says what is open for this officer; the batch service can lag a moment behind it.
  const review = useRequest(`review:${batchId}:${officer}`, async () => {
    if (!officer) return undefined;
    const [queue, history] = await Promise.all([api.queue(), api.history(batchId).catch(() => [])]);
    const item = queue.find((q) => q.batchId === batchId);
    return { item, voted: approvedThisSubmission(history, user.sub, stage) };
  });
  const [outcome, setOutcome] = useState<{ message: string; status?: BatchStatus }>();
  const notice = useRef<HTMLParagraphElement>(null);

  function report(message: string, status?: BatchStatus) {
    setOutcome({ message, status });
    batch.reload();
    review.reload();
    requestAnimationFrame(() => notice.current?.focus());
  }

  return (
    <>
      <p className="notice outcome" ref={notice} tabIndex={-1} role="status" hidden={!outcome}>
        {outcome?.message}
      </p>
      <Loaded request={batch} what="the batch">
        {(view) => {
          const status = outcome?.status ?? view.status;
          const open = review.data?.item;
          return (
            <>
              <dl className="summary">
                <div>
                  <dt>Course</dt>
                  <dd>{courses.data?.find((c) => c.courseId === view.courseId)?.name ?? view.courseId}</dd>
                </div>
                <div>
                  <dt>Status</dt>
                  <dd>
                    <StatusText status={status} />
                  </dd>
                </div>
                <div>
                  <dt>Centre</dt>
                  <dd>
                    {view.centreId}, {view.district}
                  </dd>
                </div>
                <div>
                  <dt>Updated</dt>
                  <dd>{formatMoment(view.updatedAt)}</dd>
                </div>
              </dl>
              {(status === 'RETURNED' || status === 'REJECTED') && view.lastReason && (
                <p className="notice">
                  <strong>Reason:</strong> {view.lastReason}
                </p>
              )}

              {user.role === 'CENTRE' && (status === 'DRAFT' || status === 'RETURNED') && (
                <SubmitBatch batch={view} onSubmitted={() => report('Submitted. District officers can now review it.', 'SUBMITTED')} />
              )}

              {officer && status !== 'STATE_APPROVED' && (
                <Loaded request={review} what="your queue">
                  {(data) =>
                    !data?.item ? (
                      <p className="notice">Nothing here is waiting for your decision.</p>
                    ) : (
                      <>
                        {data.item.stage === 'DISTRICT' && <p className="votes">{votesText(data.item.votes)}</p>}
                        {data.voted ? (
                          <p className="notice">You approved this batch. It needs another officer.</p>
                        ) : (
                          <DecisionPanel
                            batchId={batchId}
                            onDecided={(result, action) => report(decidedText(result, action), result.status)}
                            onConflict={(message) => report(message)}
                          />
                        )}
                      </>
                    )
                  }
                </Loaded>
              )}
              {!officer && status === 'SUBMITTED' && open === undefined && (
                <p className="notice">District officers are reviewing this batch.</p>
              )}

              {status === 'STATE_APPROVED' && (
                <Certificates
                  batchId={batchId}
                  eligible={view.candidates.filter((c) => c.eligible).length}
                  canCancel={user.role === 'STATE_OFFICER'}
                />
              )}

              <h2>Candidates</h2>
              <Candidates batch={view} />
              <button
                type="button"
                className="button"
                onClick={() => {
                  setOutcome(undefined);
                  batch.reload();
                  review.reload();
                }}
              >
                Refresh batch
              </button>
            </>
          );
        }}
      </Loaded>
    </>
  );
}

export function BatchPage() {
  const { batchId } = useParams();
  const { session } = useSession();
  if (!session || !batchId) return <Navigate to="/login" replace />;
  const home = ROLE_HOME[session.user.role];
  return (
    <Page key={batchId} title="Batch">
      <p>
        <Link to={home.path}>Back to {home.title.toLowerCase()}</Link>
      </p>
      <Batch batchId={batchId} user={session.user} />
    </Page>
  );
}
