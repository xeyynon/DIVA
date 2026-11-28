// Runs every workspace's tests with the real-Postgres/Redis ones switched on (npm run dev:infra first).
import { spawnSync } from 'node:child_process';

const result = spawnSync('npm', ['test'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, DIVA_INTEGRATION: '1' },
});
process.exit(result.status ?? 1);
