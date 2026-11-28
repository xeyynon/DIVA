// Needs the stack up (docker compose up). Run with: npm run test:scenarios
import { describe, expect, it } from 'vitest';
import { health, killService, startService, stopService, waitHealthy } from './index';

describe.skipIf(process.env.DIVA_SCENARIOS !== '1')('compose harness', () => {
  it.each([
    ['stops', stopService],
    ['kills', killService],
  ])('%s a service, which stays down until started again', async (_verb, takeDown) => {
    await waitHealthy('simulators');
    try {
      await takeDown('simulators');
      // Longer than the restart policy needs: it must not come back by itself.
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(await health('simulators')).toBe('');
      await expect(waitHealthy('simulators', 1000)).rejects.toThrow('not healthy');
    } finally {
      await startService('simulators');
    }
    await waitHealthy('simulators');
  }, 90_000);
});
