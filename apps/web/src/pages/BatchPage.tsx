import type { BatchStatus, BatchView, JwtClaims, WorkflowView } from '@diva/contracts';
import { useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { api } from '../api';
import type { Decision } from '../api/client';
import { approvedThisSubmission, eligibleCount, votesText } from '../batchText';
import { BatchProgress } from '../components/BatchProgress';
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
  const home = ROLE_HOME[user.role];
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
  const [issued, setIssued] = useState<number>();

  function report(message: string, status?: BatchStatus) {
    setOutcome({ message, status });
    batch.reload();
    review.reload();
    requestAnimationFrame(() => notice.current?.focus());
  }

  // The heading keeps the last loaded answers during a reload. A title that blinks would also pull focus
  // away from the outcome notice.
  const lastBatch = useRef<BatchView>(undefined);
  const lastVotes = useRef<number>(undefined);
  if (batch.data) lastBatch.current = batch.data;
  if (!review.loading) lastVotes.current = review.data?.item?.stage === 'DISTRICT' ? review.data.item.votes : undefined;
  const shown = lastBatch.current;
  const course = courses.data?.find((c) => c.courseId === shown?.courseId)?.name;
  const shownStatus = outcome?.status ?? shown?.status;

  return (
    <Page
      title={course ?? 'Batch'}
      intro={
        <>
          <p>
            <Link to={home.path}>Back to {home.title.toLowerCase()}</Link>
          </p>
          {shown && shownStatus && (
            <>
              <p className="headline-state">
                <StatusText status={shownStatus} />
              </p>
              <p className="lead">
                Centre {shown.centreId}, {shown.district} district. Updated {formatMoment(shown.updatedAt)}.
              </p>
              <BatchProgress
                status={shownStatus}
                votes={lastVotes.current}
                certificates={issued}
                eligible={shown.candidates.filter((c) => c.eligible).length}
              />
            </>
          )}
        </>
      }
    >
      <p className="notice outcome" ref={notice} tabIndex={-1} role="status" hidden={!outcome}>
        {outcome?.message}
      </p>
      <Loaded request={batch} what="the batch">
        {(view) => {
          const status = outcome?.status ?? view.status;
          const centreActs = user.role === 'CENTRE' && (status === 'DRAFT' || status === 'RETURNED');
          const officerActs = officer && status !== 'STATE_APPROVED';
          return (
            <>
              {(status === 'RETURNED' || status === 'REJECTED') && view.lastReason && (
                <p className="notice">
                  <strong>Reason:</strong> {view.lastReason}
                </p>
              )}

              <div className={centreActs || officerActs ? 'work work-split' : 'work'}>
              <div className="work-side">
              {centreActs && (
                <SubmitBatch batch={view} onSubmitted={() => report('Submitted. District officers can now review it.', 'SUBMITTED')} />
              )}

              {officerActs && (
                <Loaded request={review} what="your queue">
                  {(data) =>
                    !data?.item ? (
                      <p className="notice">Nothing here is waiting for your decision.</p>
                    ) : (
                      <>
                        {data.voted ? (
                          <p className="notice">You approved this batch. It needs another officer.</p>
                        ) : (
                          <DecisionPanel
                            batchId={batchId}
                            submissionVersion={view.submissionVersion}
                            onDecided={(result, action) => report(decidedText(result, action), result.status)}
                            onConflict={(message) => report(message)}
                          />
                        )}
                      </>
                    )
                  }
                </Loaded>
              )}
              </div>
              <div className="work-main">
              {status === 'STATE_APPROVED' && (
                <Certificates
                  batchId={batchId}
                  eligible={view.candidates.filter((c) => c.eligible).length}
                  canCancel={user.role === 'STATE_OFFICER'}
                  onCount={setIssued}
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
              </div>
              </div>
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

export function BatchPage() {
  const { batchId } = useParams();
  const { session } = useSession();
  if (!session || !batchId) return <Navigate to="/login" replace />;
  return <Batch key={batchId} batchId={batchId} user={session.user} />;
}
