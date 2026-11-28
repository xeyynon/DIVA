import type { CertificateView } from '@diva/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { deliveryText } from '../batchText';
import { focusAfterReload } from '../focusAfter';
import { certificatesCsv, downloadText } from '../csv';
import { useRequest } from '../useRequest';
import { loadWithheld } from '../withheld';
import { DataTable } from './DataTable';
import { Loaded, messageOf } from './Loaded';
import { StatusMark } from './StatusMark';
import { Withheld } from './Withheld';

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
type Props = { batchId: string; eligible: number; canCancel: boolean; onCount?: (count: number) => void };

export function Certificates({ batchId, eligible, canCancel, onCount }: Props) {
  const request = useRequest(`certificates:${batchId}`, () => api.certificates(batchId));
  const withheld = useRequest(`withheld:${batchId}:${canCancel}`, () => loadWithheld(api, batchId, canCancel));
  const reloadAll = () => {
    request.reload();
    withheld.reload();
  };
  const count = request.data?.length;
  useEffect(() => {
    if (count !== undefined) onCount?.(count);
  }, [count]);
  const [cancelling, setCancelling] = useState<CertificateView>();
  const [done, setDone] = useState<string>();
  const forbidden = request.error instanceof ApiError && request.error.status === 403;
  const resending = useRef(false);
  // The Resend button disappears while the list reloads: put the keyboard back on that row.
  const focusWanted = useRef<string>(undefined);
  useEffect(() => focusAfterReload(focusWanted, !request.loading, document), [request.loading]);

  async function resend(certificate: CertificateView) {
    if (resending.current) return;
    resending.current = true;
    setDone(`Re-sending ${certificate.certificateNumber}…`);
    try {
      await api.resendCertificate(certificate.certificateId);
      setDone(`${certificate.certificateNumber} is queued to be sent again. Refresh to see the result.`);
    } catch (cause) {
      setDone(
        cause instanceof ApiError && cause.status === 409
          ? "This certificate can't be re-sent now."
          : `Couldn't re-send ${certificate.certificateNumber}. ${messageOf(cause)}`,
      );
    } finally {
      resending.current = false;
      focusWanted.current = `status-${certificate.certificateId}`;
      request.reload();
    }
  }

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
      {!forbidden && withheld.error !== undefined && (
        <p className="notice" role="alert">
          Couldn't check for candidates who got no certificate. {messageOf(withheld.error)}
        </p>
      )}
      {!forbidden && canCancel && <Withheld rows={withheld.data ?? []} />}
      {forbidden ? (
        <p className="notice">You don't have access to this batch.</p>
      ) : (
        <Loaded request={request} what="certificates">
          {(list) =>
            list.length === 0 ? (
              <p>
                {withheld.data?.length
                  ? 'No certificate was issued for this batch.'
                  : 'No certificates yet. They are issued shortly after the state office approves.'}
              </p>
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
                  {
                    header: 'Holder',
                    cell: (c) => (
                      <>
                        {c.holderName}
                        {c.candidateUrl && (
                          <p>
                            <a href={c.candidateUrl} target="_blank" rel="noopener noreferrer">
                              Open holder's page<span className="visually-hidden"> for {c.certificateNumber}</span>
                            </a>
                          </p>
                        )}
                      </>
                    ),
                  },
                  {
                    header: 'Status',
                    cell: (c) => (
                      <strong id={`status-${c.certificateId}`} tabIndex={-1} className={c.status === 'VALID' ? 'state status-ok' : 'state status-bad'}>
                        <StatusMark mark={c.status === 'VALID' ? 'done' : c.status === 'CANCELLED' ? 'blocked' : 'warn'} />
                        {c.status === 'VALID' ? 'Valid' : c.status === 'CANCELLED' ? 'Cancelled' : 'Replaced'}
                      </strong>
                    ),
                  },
                  { header: 'Delivery', cell: (c) => deliveryText(c) },
                  ...(canCancel
                    ? [
                        {
                          header: 'Action',
                          cell: (c: CertificateView) =>
                            c.status === 'VALID' ? (
                              <div className="actions">
                                {c.delivery === 'FAILED' && (
                                  <button type="button" className="button" onClick={() => resend(c)}>
                                    Resend<span className="visually-hidden"> {c.certificateNumber}</span>
                                  </button>
                                )}
                                <button type="button" className="button" onClick={() => setCancelling(c)}>
                                  Cancel<span className="visually-hidden"> {c.certificateNumber}</span>
                                </button>
                              </div>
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
      <div className="actions">
        <button type="button" className="button" onClick={reloadAll}>
          Refresh certificates
        </button>
        {request.data && request.data.length > 0 && (
          <button
            type="button"
            className="button"
            onClick={() => downloadText(certificatesCsv(request.data!), `certificates-${batchId.slice(0, 8)}.csv`, 'text/csv;charset=utf-8')}
          >
            Download list (CSV)
          </button>
        )}
      </div>
    </section>
  );
}
