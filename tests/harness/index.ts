// Stop, kill and restart compose services from a test (scenarios 5 and 6). The full stack must already be up.
// Uses docker-compose.yml's project ("diva"); COMPOSE_PROJECT_NAME points it at another one.
// stop/start/kill act on the existing containers, so nothing is recreated.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../..', import.meta.url));

async function compose(...args: string[]): Promise<string> {
  const { stdout } = await run('docker', ['compose', ...args], { cwd: root });
  return stdout.trim();
}

/** SIGTERM, like a deployment or a planned shutdown. */
export async function stopService(name: string): Promise<void> {
  await compose('stop', name);
}

/** SIGKILL, like a crash: the process gets no chance to finish or clean up. */
export async function killService(name: string): Promise<void> {
  await compose('kill', '--signal', 'SIGKILL', name);
}

export async function startService(name: string): Promise<void> {
  await compose('start', name);
}

/** '' when the container is not running, otherwise starting | healthy | unhealthy. */
export async function health(name: string): Promise<string> {
  return compose('ps', '--format', '{{.Health}}', name);
}

export async function waitHealthy(name: string, timeoutMs = 60_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < end) {
    last = await health(name);
    if (last === 'healthy') return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${name} is not healthy after ${timeoutMs} ms (last: ${last || 'not running'})`);
}
