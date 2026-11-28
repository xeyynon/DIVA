// Writes the certificate signing key pair (Ed25519) and the login secret into .env. Never prints them.
//   npx tsx scripts/gen-keys.ts            keeps values that are already set
//   npx tsx scripts/gen-keys.ts --force    replaces them: certificates signed with the old key stop verifying
// Or write somewhere else: npx tsx scripts/gen-keys.ts --env path/to/file
// --public-env path/to/file also writes the public key and the login secret (never the private key).
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from 'jose';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const force = args.includes('--force');
const envFlag = args.indexOf('--env');
const envPath = envFlag >= 0 ? resolve(args[envFlag + 1]!) : resolve(root, '.env');
const example = resolve(root, '.env.example');

let text = existsSync(envPath)
  ? readFileSync(envPath, 'utf8')
  : envFlag < 0 && existsSync(example)
    ? readFileSync(example, 'utf8')
    : '';
const current = parseEnv(text);

function set(name: string, value: string) {
  // Single quotes: both Node and docker compose then read the JSON literally.
  const line = `${name}='${value}'`;
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  text = pattern.test(text) ? text.replace(pattern, () => line) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
}

const written: string[] = [];

if (force || !current.ISSUER_PRIVATE_JWK || !current.ISSUER_PUBLIC_JWK) {
  const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  const publicJwk = await exportJWK(pair.publicKey);
  const shared = { alg: 'EdDSA', use: 'sig', kid: await calculateJwkThumbprint(publicJwk) };
  set('ISSUER_PRIVATE_JWK', JSON.stringify({ ...(await exportJWK(pair.privateKey)), ...shared }));
  set('ISSUER_PUBLIC_JWK', JSON.stringify({ ...publicJwk, ...shared }));
  written.push('ISSUER_PRIVATE_JWK', 'ISSUER_PUBLIC_JWK');
}

// The sample value in .env.example is public, so it counts as not set.
if (force || !current.JWT_SECRET || current.JWT_SECRET.startsWith('test-only-')) {
  set('JWT_SECRET', randomBytes(32).toString('base64url'));
  written.push('JWT_SECRET');
}

if (written.length > 0) writeFileSync(envPath, text, { mode: 0o600 });

const publicFlag = args.indexOf('--public-env');
if (publicFlag >= 0) {
  const final = parseEnv(text);
  const lines = ['ISSUER_PUBLIC_JWK', 'JWT_SECRET'].map((name) => `${name}='${final[name]}'`);
  writeFileSync(resolve(args[publicFlag + 1]!), `${lines.join('\n')}\n`, { mode: 0o600 });
}

console.log(written.length > 0 ? `wrote ${written.join(', ')} to ${envPath}` : `nothing to do: ${envPath} already has keys`);
