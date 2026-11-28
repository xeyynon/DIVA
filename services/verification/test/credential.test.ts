// Verification checks credentials in the issuer's format (compact JWS, EdDSA, payload = CredentialClaims JSON).
// It never imports issuance code, not even in tests: the issuer side is reproduced here with jose directly.
// Keys are generated per run; no key is ever committed.
import { describe, it, expect, beforeAll } from 'vitest';
import { CompactSign, exportJWK, generateKeyPair } from 'jose';
import { checkCredential, loadIssuerPublicKey, type CredentialClaims, type IssuerPublicKey } from '../src/domain/credential';

async function issuerSign(claims: unknown, key: CryptoKey) {
  return new CompactSign(new TextEncoder().encode(JSON.stringify(claims))).setProtectedHeader({ alg: 'EdDSA', typ: 'diva-certificate+jws' }).sign(key);
}

const claims: CredentialClaims = {
  certificateId: '0b9f3c1e-0000-4000-8000-000000000001',
  certificateNumber: 'DIVA-2026-000123',
  candidateId: 'ENR-TEST-001',
  holderName: 'Test Person One',
  courseId: 'COURSE-TEST',
  courseName: 'Test Course',
  batchId: 'BATCH-TEST-1',
  ruleVersionId: 'RV-TEST-1',
  issuedAt: '2026-11-28T10:00:00.000Z',
};

async function keyPairJson() {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  return { privateKey, priv: JSON.stringify(await exportJWK(privateKey)), pub: JSON.stringify(await exportJWK(publicKey)) };
}

let jws: string;
let pub: IssuerPublicKey;
let otherPub: IssuerPublicKey;
let privJson: string;

beforeAll(async () => {
  const a = await keyPairJson();
  const b = await keyPairJson();
  privJson = a.priv;
  jws = await issuerSign(claims, a.privateKey);
  pub = await loadIssuerPublicKey(a.pub);
  otherPub = await loadIssuerPublicKey(b.pub);
});

describe('credential sign/verify', () => {
  it('a credential signed by issuance verifies with the public key alone', async () => {
    const check = await checkCredential(jws, claims.certificateNumber, pub);
    expect(check).toEqual({ ok: true, claims });
    expect(JSON.parse(Buffer.from(jws.split('.')[0], 'base64url').toString())).toMatchObject({ alg: 'EdDSA' });
  });

  it('rejects a tampered payload', async () => {
    const [h, , s] = jws.split('.');
    const forged = Buffer.from(JSON.stringify({ ...claims, holderName: 'Someone Else' })).toString('base64url');
    const check = await checkCredential(`${h}.${forged}.${s}`, claims.certificateNumber, pub);
    expect(check.ok).toBe(false);
  });

  it('rejects a credential signed by another key', async () => {
    expect((await checkCredential(jws, claims.certificateNumber, otherPub)).ok).toBe(false);
  });

  it('rejects a genuine credential attached to a different number', async () => {
    const check = await checkCredential(jws, 'DIVA-2026-000999', pub);
    expect(check).toMatchObject({ ok: false, reason: expect.stringContaining('DIVA-2026-000123') });
  });

  it('rejects garbage without throwing', async () => {
    expect((await checkCredential('not-a-jws', claims.certificateNumber, pub)).ok).toBe(false);
  });

  it('a genuinely signed payload outside the credential shape is refused', async () => {
    const { privateKey, pub: p } = await keyPairJson();
    const odd = await issuerSign({ ...claims, issuedAt: 'yesterday' }, privateKey);
    expect(await checkCredential(odd, claims.certificateNumber, await loadIssuerPublicKey(p))).toMatchObject({ ok: false });
  });

  it('rejects alg none / an unsigned token', async () => {
    const h = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const b = Buffer.from(JSON.stringify(claims)).toString('base64url');
    expect((await checkCredential(`${h}.${b}.`, claims.certificateNumber, pub)).ok).toBe(false);
  });

  it('verification refuses to load a private key as its public key', async () => {
    await expect(loadIssuerPublicKey(privJson)).rejects.toThrow(/public half/);
    await expect(loadIssuerPublicKey('')).rejects.toThrow(/not set/);
  });
});
