import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { Page } from '../components/Page';
import { VerifyResultView } from '../components/VerifyResultView';
import { useRequest } from '../useRequest';

// Public: calls only the verification service.

function Result({ number }: { number: string }) {
  const { loading, data, error, reload } = useRequest(number, () => api.verify(number));
  return (
    <>
      <div role="status">
        {loading && <p>Checking…</p>}
        {error !== undefined && (
          <p className="notice">
            Couldn't check <code>{number}</code>. {error instanceof Error ? error.message : ''} This says nothing about whether
            the certificate is valid.
          </p>
        )}
        {data && <VerifyResultView result={data} />}
      </div>
      <p>
        <button type="button" className="button" aria-busy={loading} onClick={() => !loading && reload()}>
          {error === undefined ? 'Check again' : 'Try again'}
        </button>
      </p>
    </>
  );
}

function NumberForm({ current }: { current?: string }) {
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [missing, setMissing] = useState(false);

  function check(event: FormEvent) {
    event.preventDefault();
    const number = value.trim().toUpperCase();
    setMissing(!number);
    if (number && number !== current) navigate(`/verify/${encodeURIComponent(number)}`);
  }

  return (
    <form className="card" onSubmit={check} noValidate>
      <label htmlFor="certificate-number">{current ? 'Check another certificate number' : 'Certificate number'}</label>
      <input
        id="certificate-number"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        placeholder="DIVA-2026-000123"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-invalid={missing || undefined}
        aria-describedby={missing ? 'number-error' : undefined}
      />
      {missing && (
        <p id="number-error" className="form-error" role="alert">
          Enter the number printed on the certificate.
        </p>
      )}
      <button type="submit" className={current ? 'button' : 'button button-primary'}>
        Check certificate
      </button>
    </form>
  );
}

export function VerifyPage() {
  const { number } = useParams();
  return (
    // Keyed by number: a new number starts a fresh page and moves focus to its heading.
    <Page key={number ?? ''} title="Certificate check" narrow>
      {number && <Result number={number} />}
      <NumberForm current={number} />
    </Page>
  );
}
