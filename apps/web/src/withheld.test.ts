import { describe, expect, it, vi } from 'vitest';
import type { Api } from './api/client';
import { loadWithheld } from './withheld';

const row = { batchId: 'b1', candidateId: 'C-1', fullName: 'A', existingCertificateNumber: 'DIVA-2026-000123', existingHolderName: 'B', recordedAt: '2026-11-28T06:00:00.000Z' };
const answering = () => ({ withheld: vi.fn<Api['withheld']>(async () => [row]) });

describe('who is shown the candidates without a certificate', () => {
  it('RV-B1: a viewer outside the state office gets nothing, and nothing is asked', async () => {
    const api = answering();
    await expect(loadWithheld(api, 'b1', false)).resolves.toEqual([]);
    expect(api.withheld).not.toHaveBeenCalled();
  });

  it('RV-B1: the state office still gets the list', async () => {
    await expect(loadWithheld(answering(), 'b1', true)).resolves.toEqual([row]);
  });
});
