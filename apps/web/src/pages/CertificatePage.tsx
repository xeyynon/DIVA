import type { CertificatePublicView } from '@diva/contracts';
import { useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { downloadImage, linkedInUrl } from '../certificateActions';
import { CertificateSheet } from '../components/CertificateSheet';
import { messageOf } from '../components/Loaded';
import { Page } from '../components/Page';
import { StatusMark } from '../components/StatusMark';
import { useRequest } from '../useRequest';

// The holder's own page: no sign-in. The private token in the link is the only key, so nothing here logs or shares it.

function Actions({ view, sheet }: { view: CertificatePublicView; sheet: React.RefObject<SVGSVGElement | null> }) {
  const [note, setNote] = useState('');

  async function saveImage() {
    setNote('');
    try {
      await downloadImage(sheet.current!, `${view.certificateNumber}.png`);
      setNote('Image saved to your downloads.');
    } catch (cause) {
      setNote(`Couldn't make the image. ${messageOf(cause)}`);
    }
  }

  async function share() {
    setNote('');
    try {
      if (navigator.share) return await navigator.share({ title: `Certificate ${view.certificateNumber}`, url: view.verifyUrl });
      await navigator.clipboard.writeText(view.verifyUrl);
      setNote('Verification link copied.');
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return; // the viewer closed the share sheet
      setNote(`Copy this link to share it: ${view.verifyUrl}`);
    }
  }

  if (view.status !== 'VALID') {
    return (
      <div className="glass actions-panel">
        <p>Downloading and sharing are turned off because this certificate is no longer valid.</p>
        {view.replacedBy && (
          <p>
            It was replaced by <Link to={`/verify/${encodeURIComponent(view.replacedBy)}`}>{view.replacedBy}</Link>.
          </p>
        )}
        <a className="button" href={view.verifyUrl}>
          Verify this certificate
        </a>
      </div>
    );
  }

  return (
    <div className="glass actions-panel">
      {view.pdfUrl ? (
        <a className="button button-primary button-glow" href={view.pdfUrl} rel="noreferrer">
          Download PDF
        </a>
      ) : (
        <p>No PDF in sample data.</p>
      )}
      <button type="button" className="button" onClick={saveImage}>
        Download image
      </button>
      <a className="button" href={linkedInUrl(view)} target="_blank" rel="noopener noreferrer">
        Add to LinkedIn
      </a>
      <button type="button" className="button" onClick={share}>
        Share verification link
      </button>
      <a className="button" href={view.verifyUrl}>
        Verify this certificate
      </a>
      <p role="status" className="hint">
        {note}
      </p>
      <p className="hint">Keep this page's address to yourself: it shows your full name. The shared link shows only part of it.</p>
    </div>
  );
}

const NOT_VALID_LINK = [403, 404, 422];

function Holder({ number, token }: { number: string; token: string }) {
  const request = useRequest(`certificate:${number}:${token}`, () => api.certificatePage(number, token));
  const sheet = useRef<SVGSVGElement>(null);
  const { data: view, error } = request;

  if (error instanceof ApiError && NOT_VALID_LINK.includes(error.status)) return <InvalidLink />;

  return (
    <Page
      title="Your certificate"
      intro={
        view && (
          <p className={view.status === 'VALID' ? 'state headline-state status-ok valid-glow' : 'state headline-state status-bad'}>
            <StatusMark mark={view.status === 'VALID' ? 'done' : view.status === 'CANCELLED' ? 'blocked' : 'warn'} />
            {view.status === 'VALID' ? 'Valid' : view.status === 'CANCELLED' ? 'Cancelled: this certificate is not valid' : 'Replaced: this certificate is no longer valid'}
          </p>
        )
      }
    >
      {request.loading && <p role="status">Loading your certificate…</p>}
      {error !== undefined && (
        <div className="notice" role="alert">
          <p>Couldn't load your certificate. {messageOf(error)}</p>
          <button type="button" className="button" onClick={request.reload}>
            Try again
          </button>
        </div>
      )}
      {view && (
        <div className="cert-layout">
          <CertificateSheet view={view} svgRef={sheet} />
          <Actions view={view} sheet={sheet} />
        </div>
      )}
    </Page>
  );
}

function InvalidLink() {
  return (
    <Page title="This link is not valid" narrow>
      <p>Open the link exactly as it arrived in your message. Anyone can check a certificate number without a private link.</p>
      <p>
        <Link to="/verify">Check a certificate number</Link>
      </p>
    </Page>
  );
}

export function CertificatePage() {
  const { number } = useParams();
  const [search] = useSearchParams();
  const token = search.get('t');
  return number && token ? <Holder key={`${number}:${token}`} number={number} token={token} /> : <InvalidLink />;
}
