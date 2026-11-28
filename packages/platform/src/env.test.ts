import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fillFromFiles } from './env';

describe('fillFromFiles', () => {
  it('fills unset and empty variables, keeps set ones, and skips a missing file', () => {
    const folder = mkdtempSync(join(tmpdir(), 'diva-env-'));
    const file = join(folder, 'keys.env');
    writeFileSync(file, `JWT_SECRET='from-file'\nISSUER_PUBLIC_JWK='{"kty":"OKP"}'\nKEPT=from-file\n`);
    const env: NodeJS.ProcessEnv = { JWT_SECRET: '', KEPT: 'already-set' };
    fillFromFiles(`${join(folder, 'absent.env')},${file}`, env);
    expect(env).toEqual({ JWT_SECRET: 'from-file', ISSUER_PUBLIC_JWK: '{"kty":"OKP"}', KEPT: 'already-set' });
  });
});
