import type { CertificateView } from '@diva/contracts';
import { describe, expect, it } from 'vitest';
import { certificatesCsv } from './csv';

const certificate = (holderName: string): CertificateView => ({
  certificateId: 'id-1',
  certificateNumber: 'DIVA-2026-000123',
  candidateId: 'C-1',
  holderName,
  courseName: 'Sample course',
  batchId: 'b-1',
  status: 'VALID',
  delivery: 'FAILED',
  issuedAt: '2026-11-28T06:00:00.000Z',
  candidateUrl: 'http://localhost:5173/certificate/DIVA-2026-000123?t=private',
});

describe('certificate list CSV', () => {
  it('has a header and the words shown on screen', () => {
    expect(certificatesCsv([certificate('Asha Example')])).toBe(
      'Number,Holder,Status,Delivery,Issued\r\nDIVA-2026-000123,Asha Example,Valid,Delivery failed,2026-11-28T06:00:00.000Z\r\n',
    );
  });

  it.each([
    ['CANCELLED', 'Not sent (cancelled)'],
    ['REPLACED', 'Not sent (replaced)'],
  ] as const)('BW-B6, RV-B3: a %s certificate that was never sent reads "%s"', (status, words) => {
    expect(certificatesCsv([{ ...certificate('Asha'), status, delivery: 'PENDING' }])).toContain(`,${words},`);
  });

  it('quotes commas and quotation marks', () => {
    expect(certificatesCsv([certificate('Sample, "Asha"')])).toContain(',"Sample, ""Asha""",');
  });

  it.each(['=HYPERLINK("x")', '+1', '-1', '@sum'])('keeps %s as text, not a formula', (name) => {
    expect(certificatesCsv([certificate(name)])).toMatch(/,"?'[=+\-@]/);
  });

  it('never includes the private link', () => {
    expect(certificatesCsv([certificate('Asha')])).not.toContain('private');
  });
});
