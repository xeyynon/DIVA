// Runs the tests under tests/ against a running stack (docker compose up), one file at a time
// because they stop and start shared services.
import { spawnSync } from 'node:child_process';

const result = spawnSync('npx', ['vitest', 'run', '--root', 'tests', '--no-file-parallelism'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, DIVA_SCENARIOS: '1' },
});
process.exit(result.status ?? 1);
