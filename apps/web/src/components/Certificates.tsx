import type { CertificateView } from '@diva/contracts';
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { DELIVERY } from '../batchText';
import { useRequest } from '../useRequest';
import { DataTable } from './DataTable';
import { Loaded, messageOf } from './Loaded';
import { StatusMark } from './StatusMark';

function CancelForm({ certificate, onDone, onKeep }: { certificate: CertificateView; onDone: () => void; onKeep: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function cancel(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    if (reason.trim().length < 3) return setError('Give a reason of at least 3 characters.');
    inFlight.current = true;
    setBusy(true);
    try {
      await api.cancelCertificate(certificate.certificateId, reason.trim());
      onDone();
    } catch (cause) {
      setError(`Couldn't cancel the certificate. ${messageOf(cause)}`);
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form className="card panel" onSubmit={cancel} noValidate>
      <h3>
        Cancel <code>{certificate.certificateNumber}</code>
      </h3>
      <p>{certificate.holderName}'s certificate will show as cancelled to everyone who checks it. This cannot be undone.</p>
      <label htmlFor="cancel-reason">Reason</label>
      <textarea
        id="cancel-reason"
        rows={2}
        autoFocus
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
          setError(undefined);
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'cancel-error' : undefined}
      />
      {error && (
        <p id="cancel-error" className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="button button-danger" aria-busy={busy}>
          {busy ? 'Cancelling…' : 'Cancel this certificate'}
        </button>
        <button type="button" className="button" onClick={onKeep}>
          Keep it
        </button>
      </div>
    </form>
  );
}

/** The certificates of an approved batch. Only the state office may cancel. */
export function Certificates({ batchId, eligible, canCancel }: { batchId: string; eligible: number; canCancel: boolean }) {
  const request = useRequest(`certificates:${batchId}`, () => api.certificates(batchId));
  const [cancelling, setCancelling] = useState<CertificateView>();
  const [done, setDone] = useState<string>();
  const forbidden = request.error instanceof ApiError && request.error.status === 403;

  return (
    <section aria-labelledby="certificates-heading">
      <h2 id="certificates-heading">Certificates</h2>
      <p role="status">{done}</p>
      {cancelling && (
        <CancelForm
          key={cancelling.certificateId}
          certificate={cancelling}
          onKeep={() => setCancelling(undefined)}
          onDone={() => {
            setDone(`${cancelling.certificateNumber} is cancelled. The public check shows it within a few seconds.`);
            setCancelling(undefined);
            request.reload();
          }}
        />
      )}
      {forbidden ? (
        <p className="notice">You don't have access to this batch.</p>
      ) : (
        <Loaded request={request} what="certificates">
          {(list) =>
            list.length === 0 ? (
              <p>No certificates yet. They are issued shortly after the state office approves.</p>
            ) : (
              <DataTable
                // Both counts: they differ while issuing, and when someone already holds a valid certificate for the course.
                caption={`${list.length} ${list.length === 1 ? 'certificate' : 'certificates'} in this batch, ${eligible} eligible candidates`}
                rows={list}
                rowKey={(c) => c.certificateId}
                columns={[
                  {
                    header: 'Number',
                    cell: (c) => (
                      <Link to={`/verify/${encodeURIComponent(c.certificateNumber)}`}>
                        <code>{c.certificateNumber}</code>
                      </Link>
                    ),
                  },
                  { header: 'Holder', cell: (c) => c.holderName },
                  {
                    header: 'Status',
                    cell: (c) => (
                      <strong className={c.status === 'VALID' ? 'state status-ok' : 'state status-bad'}>
                        <StatusMark mark={c.status === 'VALID' ? 'done' : c.status === 'CANCELLED' ? 'blocked' : 'warn'} />
                        {c.status === 'VALID' ? 'Valid' : c.status === 'CANCELLED' ? 'Cancelled' : 'Replaced'}
                      </strong>
                    ),
                  },
                  { header: 'Delivery', cell: (c) => DELIVERY[c.delivery] ?? c.delivery },
                  ...(canCancel
                    ? [
                        {
                          header: 'Action',
                          cell: (c: CertificateView) =>
                            c.status === 'VALID' ? (
                              <button type="button" className="button" onClick={() => setCancelling(c)}>
                                Cancel<span className="visually-hidden"> {c.certificateNumber}</span>
                              </button>
                            ) : (
                              '—'
                            ),
                        },
                      ]
                    : []),
                ]}
              />
            )
          }
        </Loaded>
      )}
      <button type="button" className="button" onClick={request.reload}>
        Refresh certificates
      </button>
    </section>
  );
}
