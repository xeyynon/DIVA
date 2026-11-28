import type { VerifyResult } from '@diva/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { VerifyResultView } from './VerifyResultView';

const base = { certificateNumber: 'DIVA-2026-000123', checkedAt: '2026-11-28T05:00:00.000Z' };
const holder = { holderNameMasked: 'A*** E***', courseName: 'Sample course', issuedAt: '2026-11-25T10:00:00.000Z' };

const render = (result: VerifyResult) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <VerifyResultView result={result} />
    </MemoryRouter>,
  );

describe('verify result', () => {
  it('shows a valid certificate with its facts', () => {
    const html = render({ ...base, ...holder, status: 'VALID' });
    expect(html).toContain('>Valid<');
    expect(html).toContain('A*** E***');
    expect(html).toContain('25 Nov 2026');
  });

  it.each([
    ['CANCELLED', 'not valid'],
    ['REPLACED', 'no longer valid'],
  ] as const)('never presents a %s certificate as valid', (status, words) => {
    const html = render({ ...base, ...holder, status });
    expect(html).toContain(words);
    expect(html).not.toContain('>Valid<');
    expect(html).not.toContain('status-ok');
  });

  it('links a replaced certificate to the new number', () => {
    const html = render({ ...base, ...holder, status: 'REPLACED', replacedBy: 'DIVA-2026-000124' });
    expect(html).toContain('href="/verify/DIVA-2026-000124"');
  });

  it('shows no holder facts when nothing was found', () => {
    const html = render({ ...base, status: 'NOT_FOUND' });
    expect(html).toContain('>Not found<');
    expect(html).not.toContain('Holder');
  });

  it('warns against a record whose signature fails, and repeats none of its facts', () => {
    const html = render({ ...base, ...holder, status: 'INVALID' });
    expect(html).toContain('Do not trust this certificate');
    expect(html).toContain('status-bad');
    expect(html).not.toContain('status-ok');
    expect(html).not.toContain('A*** E***');
    expect(html).not.toContain('Sample course');
  });

  it('uses a dash for a missing fact', () => {
    expect(render({ ...base, status: 'VALID' })).toContain('<dd>—</dd>');
  });

  it.each(['SUSPENDED', 'toString', undefined])('does not guess when the status is %s', (status) => {
    const html = render({ ...base, ...holder, status } as unknown as VerifyResult);
    expect(html).toContain('couldn&#x27;t be read');
    expect(html).not.toContain('A*** E***');
  });
});
