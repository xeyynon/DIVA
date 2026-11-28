import { describe, it, expect } from 'vitest';
import { compactVerify, exportJWK, generateKeyPair } from 'jose';
import { loadIssuerKey, signCredential, CREDENTIAL_TYP } from '../src/domain/credential';

describe('issuer key + signing', () => {
  it('signs with EdDSA, typ and the JWK kid; payload is exactly the claims', async () => {
    const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const jwk = { ...(await exportJWK(privateKey)), kid: 'test-kid-1' };
    const claims = {
      certificateId: 'c1',
      certificateNumber: 'DIVA-2026-000001',
      candidateId: 'ENR-TEST-001',
      holderName: 'Test Person',
      courseId: 'COURSE-TEST',
      courseName: 'Test Course',
      batchId: 'B1',
      ruleVersionId: 'RV1',
      issuedAt: '2026-11-28T10:00:00.000Z',
    };
    const jws = await signCredential(claims, await loadIssuerKey(JSON.stringify(jwk)));
    const { payload, protectedHeader } = await compactVerify(jws, publicKey);
    expect(protectedHeader).toEqual({ alg: 'EdDSA', typ: CREDENTIAL_TYP, kid: 'test-kid-1' });
    expect(JSON.parse(new TextDecoder().decode(payload))).toEqual(claims);
  });

  it('refuses claims outside the contract shape and drops extra fields', async () => {
    const { privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const issuer = await loadIssuerKey(JSON.stringify(await exportJWK(privateKey)));
    const claims = {
      certificateId: 'c1', certificateNumber: 'DIVA-2026-000001', candidateId: 'ENR-TEST-001', holderName: 'Test Person',
      courseId: 'COURSE-TEST', courseName: 'Test Course', batchId: 'B1', ruleVersionId: 'RV1', issuedAt: '2026-11-28T10:00:00.000Z',
    };
    await expect(signCredential({ ...claims, issuedAt: 'yesterday' }, issuer)).rejects.toThrow();
    const jws = await signCredential({ ...claims, phone: '+910000000000' } as typeof claims, issuer);
    expect(JSON.parse(Buffer.from(jws.split('.')[1], 'base64url').toString())).not.toHaveProperty('phone');
  });

  it('fails loudly when the key is missing or not Ed25519', async () => {
    await expect(loadIssuerKey('')).rejects.toThrow(/not set/);
    await expect(loadIssuerKey(JSON.stringify({ kty: 'RSA', n: 'x', e: 'AQAB', d: 'y' }))).rejects.toThrow(/Ed25519/);
  });
});
