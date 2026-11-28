import { useParams } from 'react-router-dom';
import { api } from '../api';
import { NumberForm } from '../components/NumberForm';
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

export function VerifyPage() {
  const { number } = useParams();
  return (
    // Keyed by number: a new number starts a fresh page and moves focus to its heading.
    <Page key={number ?? ''} title="Certificate check" narrow>
      {number && <Result number={number} />}
      <NumberForm current={number} label={number ? 'Check another certificate number' : 'Certificate number'} primary={!number} />
    </Page>
  );
}
