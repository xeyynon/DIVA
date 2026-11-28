import type { WithheldView } from '@diva/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { Withheld } from './Withheld';

const row = (candidateId: string, fullName: string, existingHolderName: string): WithheldView => ({
  batchId: 'b1',
  candidateId,
  fullName,
  existingCertificateNumber: 'DIVA-2026-000123',
  existingHolderName,
  recordedAt: '2026-11-28T06:00:00.000Z',
});

const render = (rows: WithheldView[]) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <Withheld rows={rows} />
    </MemoryRouter>,
  );

describe('candidates who got no certificate', () => {
  it('BW-B4: are listed with the sheet name, the existing certificate and its holder', () => {
    const html = render([row('C-1', 'Asha Example', 'Ravi Sample')]);
    expect(html).toContain('1 eligible candidate got no certificate because their candidate id already holds one');
    for (const text of ['C-1', 'Asha Example', 'DIVA-2026-000123', 'Ravi Sample', 'href="/verify/DIVA-2026-000123"']) expect(html).toContain(text);
  });

  it('BW-B4: point out when the two names differ, and only then', () => {
    expect(render([row('C-1', 'Asha Example', 'Ravi Sample')])).toContain('Different name');
    expect(render([row('C-1', 'Asha Example', 'Asha Example')])).not.toContain('Different name');
  });

  it('BW-B4: are counted in the plural', () => {
    const html = render([row('C-1', 'A', 'A'), row('C-2', 'B', 'B')]);
    expect(html).toContain('2 eligible candidates got no certificate because their candidate id already holds one');
  });

  it('shows nothing when everyone got one', () => {
    expect(render([])).toBe('');
  });
});
