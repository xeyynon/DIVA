import type { CertificatePublicView } from '@diva/contracts';
import type { Ref } from 'react';
import { formatDay } from '../format';

export const SHEET = { width: 1200, height: 850 };

/** Squeezes a line that would run past `max`, using a rough width per character. */
function fit(text: string, size: number, max: number) {
  return text.length * size * 0.56 > max ? { textLength: max, lengthAdjust: 'spacingAndGlyphs' as const } : {};
}

const STAMP = { CANCELLED: 'CANCELLED', REPLACED: 'REPLACED' } as const;

/** The certificate itself, as one self-contained drawing so it can also be saved as an image. */
export function CertificateSheet({ view, svgRef }: { view: CertificatePublicView; svgRef?: Ref<SVGSVGElement> }) {
  const valid = view.status === 'VALID';
  return (
    <svg
      ref={svgRef}
      className="cert"
      viewBox={`0 0 ${SHEET.width} ${SHEET.height}`}
      role="img"
      aria-label={`Certificate of Completion for ${view.holderName}, ${view.courseName}, number ${view.certificateNumber}${valid ? '' : `, ${view.status.toLowerCase()}`}`}
    >
      <defs>
        <linearGradient id="cert-frame" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" className="cert-stop-a" />
          <stop offset="1" className="cert-stop-b" />
        </linearGradient>
      </defs>
      <rect width="1200" height="850" className="cert-paper" />
      <rect x="22" y="22" width="1156" height="806" rx="10" fill="none" stroke="url(#cert-frame)" strokeWidth="18" />
      <rect x="48" y="48" width="1104" height="754" rx="4" className="cert-rule" />
      <g textAnchor="middle">
        <text x="600" y="132" className="cert-issuer" {...fit(view.issuerName, 28, 1000)}>
          {view.issuerName}
        </text>
        <text x="600" y="228" className="cert-title">
          Certificate of Completion
        </text>
        <text x="600" y="298" className="cert-small">
          This certifies that
        </text>
        <text x="600" y="388" className="cert-holder" {...fit(view.holderName, 68, 1020)}>
          {view.holderName}
        </text>
        <path d="M300 420H900" className="cert-rule" />
        <text x="600" y="475" className="cert-small">
          has completed the course
        </text>
        <text x="600" y="538" className="cert-course" {...fit(view.courseName, 40, 1020)}>
          {view.courseName}
        </text>
      </g>
      <text x="110" y="645" className="cert-label">
        Issued on
      </text>
      <text x="110" y="680" className="cert-fact">
        {formatDay(view.issuedAt)}
      </text>
      <text x="110" y="725" className="cert-label">
        Certificate number
      </text>
      <text x="110" y="762" className="cert-number">
        {view.certificateNumber}
      </text>
      {valid && (
        <g transform="translate(600 680)">
          <path d="m-24 40-16 56 22-12 14 20 10-60ZM24 40l16 56-22-12-14 20-10-60Z" className="cert-seal" />
          <circle r="60" className="cert-seal" />
          <circle r="47" className="cert-seal-ring" />
          <path d="m-22 2 15 15 31-33" className="cert-seal-tick" />
        </g>
      )}
      <image href={view.qrDataUrl} x="930" y="590" width="160" height="160" />
      <text x="1010" y="778" textAnchor="middle" className="cert-label">
        Scan to verify
      </text>
      {view.status !== 'VALID' && (
        <g transform="translate(600 440) rotate(-14)" textAnchor="middle">
          <rect x="-390" y="-90" width="780" height="180" rx="14" className="cert-stamp-box" />
          <text y="36" className="cert-stamp">
            {STAMP[view.status] ?? 'NOT VALID'}
          </text>
        </g>
      )}
    </svg>
  );
}
