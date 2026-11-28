// Loads the repo-root .env once, if present. Variables already set (shell, docker compose) win.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

/**
 * Fills variables that are unset or empty from the given files. Docker compose uses it for the keys
 * generated on first start: it passes an empty value when .env does not provide one.
 */
export function fillFromFiles(list: string | undefined, env: NodeJS.ProcessEnv = process.env) {
  for (const file of (list ?? '').split(',').filter(Boolean)) {
    if (!existsSync(file)) continue;
    for (const [name, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
      if (!env[name]) env[name] = value;
    }
  }
}

fillFromFiles(process.env.DIVA_ENV_FILES);
