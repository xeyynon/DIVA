import { describe, expect, it } from 'vitest';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '../demoAccounts';
import { createFixtureApi } from './fixtures';

const api = createFixtureApi(() => undefined);

describe('sample data', () => {
  it.each(DEMO_ACCOUNTS.map((a) => a.username))('signs in the demo account %s', async (username) => {
    await expect(api.login(username, DEMO_PASSWORD)).resolves.toMatchObject({ token: 'sample-token' });
  });

  it.each([
    ['centre.north', 'wrong'],
    ['toString', DEMO_PASSWORD],
  ])('rejects %s / %s', async (username, password) => {
    await expect(api.login(username, password)).rejects.toMatchObject({ status: 401 });
  });

  it.each([
    ['DIVA-2026-000001', 'VALID'],
    ['DIVA-2026-000002', 'CANCELLED'],
    ['DIVA-2026-000003', 'REPLACED'],
    ['DIVA-2026-000005', 'INVALID'],
    ['DIVA-2026-999999', 'NOT_FOUND'],
  ])('has %s as %s', async (number, status) => {
    await expect(api.verify(number)).resolves.toMatchObject({ status });
  });

  it('never returns a full holder name to the public check', async () => {
    const result = await api.verify('DIVA-2026-000001');
    expect(JSON.stringify(result)).not.toContain('Asha');
  });

  it("opens a holder's page only with its link token", async () => {
    await expect(api.certificatePage('DIVA-2026-000001', 'sample-link')).resolves.toMatchObject({ holderName: 'Asha Example' });
    await expect(api.certificatePage('DIVA-2026-000001', 'guess')).rejects.toMatchObject({ status: 404 });
  });

  it('refuses writes instead of pretending they happened', async () => {
    await expect(api.submitBatch('sample-batch-submitted')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
