// Our own drawings. Colours come from the tokens through CSS classes.

/** The DIVA mark: a seal with a check. */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
      <circle cx="12" cy="12" r="11" className="art-action" />
      <path d="m7 12.5 3.5 3.5L17 9" className="art-tick" />
    </svg>
  );
}

/** A drawing of a certificate, marked SAMPLE: it shows no real person, course or number. */
export function CertificateArt() {
  return (
    <svg className="certificate-art" viewBox="0 0 420 300" aria-hidden="true">
      <rect x="2" y="2" width="416" height="296" rx="6" className="art-paper" />
      <rect x="16" y="16" width="388" height="268" rx="3" className="art-frame" />
      <rect x="23" y="23" width="374" height="254" rx="2" className="art-frame-thin" />
      <text x="210" y="70" textAnchor="middle" className="art-title">
        CERTIFICATE
      </text>
      <text x="210" y="93" textAnchor="middle" className="art-note">
        SAMPLE
      </text>
      <rect x="110" y="118" width="200" height="16" rx="3" className="art-ink" />
      <rect x="70" y="152" width="280" height="7" rx="3" className="art-line" />
      <rect x="100" y="170" width="220" height="7" rx="3" className="art-line" />
      <rect x="55" y="238" width="104" height="7" rx="3" className="art-line" />
      <rect x="55" y="253" width="70" height="7" rx="3" className="art-line" />
      <g transform="translate(325 228)">
        <path d="m-14 24-9 32 13-7 8 12 6-34ZM14 24l9 32-13-7-8 12-6-34Z" className="art-action" />
        <circle r="36" className="art-action" />
        <circle r="28" className="art-ring" />
        <path d="m-13 1 9 9 18-19" className="art-tick" />
      </g>
    </svg>
  );
}
