import type { WorkflowView } from '@diva/contracts';
import { useRef, useState } from 'react';
import { api } from '../api';
import type { Decision } from '../api/client';
import { sendDecision } from '../decision';
import { messageOf } from './Loaded';

type Props = {
  batchId: string;
  /** From the batch shown beside this panel. */
  submissionVersion: number | undefined;
  onDecided: (view: WorkflowView, action: Decision['action']) => void;
  /** The batch changed under us: reload it. */
  onConflict: (message: string) => void;
};

export function DecisionPanel({ batchId, submissionVersion, onDecided, onConflict }: Props) {
  const [reason, setReason] = useState('');
  const [confirmReject, setConfirmReject] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function decide(action: Decision['action']) {
    if (inFlight.current) return;
    const trimmed = reason.trim();
    if (action !== 'approve' && trimmed.length < 3) {
      setConfirmReject(false);
      return setError(`Give a reason of at least 3 characters to ${action} this batch.`);
    }
    if (action === 'reject' && !confirmReject) {
      setError(undefined);
      return setConfirmReject(true);
    }
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await sendDecision(api, batchId, action, trimmed, submissionVersion);
      if ('view' in result) onDecided(result.view, action);
      else onConflict(result.conflict);
    } catch (cause) {
      setError(`Couldn't record the decision. ${messageOf(cause)}`);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="card panel" aria-labelledby="decision-heading" aria-busy={busy}>
      <h2 id="decision-heading">Your decision</h2>
      <button type="button" className="button button-primary" onClick={() => decide('approve')}>
        {busy ? 'Recording…' : 'Approve batch'}
      </button>
      <label htmlFor="reason">Reason (needed to return or reject)</label>
      <textarea
        id="reason"
        rows={3}
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
          setError(undefined);
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'decision-error' : undefined}
      />
      {error && (
        <p id="decision-error" className="form-error" role="alert">
          {error}
        </p>
      )}
      {confirmReject && <p role="status">Rejecting is final: the centre cannot resubmit this batch.</p>}
      <div className="actions">
        <button type="button" className="button" onClick={() => decide('return')}>
          Return to centre
        </button>
        <button type="button" className="button button-danger" onClick={() => decide('reject')}>
          {confirmReject ? 'Confirm rejection' : 'Reject batch'}
        </button>
        {confirmReject && (
          <button type="button" className="button" onClick={() => setConfirmReject(false)}>
            Keep batch
          </button>
        )}
      </div>
    </section>
  );
}
