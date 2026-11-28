import type { VerifyResult } from '@diva/contracts';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { formatDay, formatMoment } from '../format';

// A different shape for each status, so they read apart without colour.
const STATUSES: Record<VerifyResult['status'], { word: string; tone: string; meaning: string; shape: ReactNode }> = {
  VALID: {
    word: 'Valid',
    tone: 'ok',
    meaning: 'This certificate was issued and is valid.',
    shape: (
      <>
        <circle cx="12" cy="12" r="11" fill="currentColor" stroke="none" />
        <path d="m7 12.5 3.5 3.5L17 9" className="status-cut" />
      </>
    ),
  },
  CANCELLED: {
    word: 'Cancelled',
    tone: 'bad',
    meaning: 'This certificate was cancelled. It is not valid.',
    shape: (
      <>
        <circle cx="12" cy="12" r="10" />
        <path d="M5 19 19 5" />
      </>
    ),
  },
  REPLACED: {
    word: 'Replaced',
    tone: 'warn',
    meaning: 'This certificate was replaced. It is no longer valid.',
    shape: (
      <>
        <path d="M12 2.5 22.5 21h-21Z" />
        <path d="M12 9.5v5M12 17.5v.5" />
      </>
    ),
  },
  INVALID: {
    word: 'Invalid',
    tone: 'bad',
    meaning: 'A record with this number exists, but its signature does not check out. Do not trust this certificate.',
    shape: (
      <>
        <path d="M7.5 2h9L22 7.5v9L16.5 22h-9L2 16.5v-9Z" />
        <path d="m8.5 8.5 7 7M15.5 8.5l-7 7" />
      </>
    ),
  },
  NOT_FOUND: {
    word: 'Not found',
    tone: 'none',
    meaning:
      'No certificate with this number was found. Compare the number with the certificate; one issued moments ago may not show yet.',
    shape: (
      <>
        <circle cx="12" cy="12" r="10" strokeDasharray="4 3" />
        <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17v.5" />
      </>
    ),
  },
};

export function VerifyResultView({ result }: { result: VerifyResult }) {
  const status = Object.hasOwn(STATUSES, result.status) ? STATUSES[result.status] : undefined;
  // Anything unexpected is never presented as a certificate.
  if (!status) {
    return (
      <p className="notice">
        The answer from the verification service couldn't be read. This says nothing about whether the certificate is valid.
      </p>
    );
  }
  // Facts are shown only when there is a record that can be trusted.
  const showFacts = result.status !== 'NOT_FOUND' && result.status !== 'INVALID';

  return (
    <div className="sheet">
      <p className={`status status-${status.tone}`}>
        <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {status.shape}
        </svg>
        <span>{status.word}</span>
      </p>
      <p>{status.meaning}</p>
      {result.status === 'REPLACED' &&
        (result.replacedBy ? (
          <p>
            <Link to={`/verify/${encodeURIComponent(result.replacedBy)}`}>
              Check the replacement, <code>{result.replacedBy}</code>
            </Link>
          </p>
        ) : (
          <p>The replacement's number was not given.</p>
        ))}
      <p className="register">
        <span>Certificate number</span> <code>{result.certificateNumber}</code>
      </p>
      <dl className="facts">
        {showFacts && (
          <>
            <dt>Holder (partly hidden)</dt>
            <dd className="holder">{result.holderNameMasked ?? '—'}</dd>
            <dt>Course</dt>
            <dd>{result.courseName ?? '—'}</dd>
            <dt>Issued</dt>
            <dd>{formatDay(result.issuedAt)}</dd>
          </>
        )}
        <dt>Checked at</dt>
        <dd>{formatMoment(result.checkedAt)}</dd>
      </dl>
    </div>
  );
}
