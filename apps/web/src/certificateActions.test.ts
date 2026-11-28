import type { CertificatePublicView } from '@diva/contracts';
import { describe, expect, it } from 'vitest';
import { linkedInUrl } from './certificateActions';

const view: CertificatePublicView = {
  certificateNumber: 'DIVA-2026-000123',
  holderName: 'Asha Example',
  courseName: 'Sales & Service',
  issuerName: 'Sample issuer',
  issuedAt: '2026-11-28T06:00:00.000Z',
  status: 'VALID',
  verifyUrl: 'http://localhost:5173/verify/DIVA-2026-000123',
  pdfUrl: 'http://localhost:5173/api/issuance/certificates/DIVA-2026-000123/pdf?t=private',
  qrDataUrl: 'data:image/png;base64,AA==',
};

describe('LinkedIn link', () => {
  it('carries the certificate facts, safely encoded', () => {
    const url = new URL(linkedInUrl(view));
    expect(url.origin + url.pathname).toBe('https://www.linkedin.com/profile/add');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      startTask: 'CERTIFICATION_NAME',
      name: 'Sales & Service',
      organizationName: 'Sample issuer',
      issueYear: '2026',
      issueMonth: '11',
      certUrl: view.verifyUrl,
      certId: view.certificateNumber,
    });
  });

  it('never carries the private token or the holder name', () => {
    expect(linkedInUrl(view)).not.toContain('private');
    expect(linkedInUrl(view)).not.toContain('Asha');
  });

  it('leaves out an unreadable issue date', () => {
    expect(linkedInUrl({ ...view, issuedAt: 'unknown' })).not.toContain('issueYear');
  });
});
