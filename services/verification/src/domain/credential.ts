// Checks the issuer's signature with ISSUER_PUBLIC_JWK from env. Never calls issuance, so verification keeps
// answering when issuance is down.
import { compactVerify, importJWK, type JWK } from 'jose';
import { CertificateIssued } from '@diva/contracts';
import type { z } from 'zod';

/** Same shape issuance signs: CertificateIssued minus credentialJws and replaces (built from the contract, not imported). */
export const CredentialClaims = CertificateIssued.omit({ credentialJws: true, replaces: true });
export type CredentialClaims = z.infer<typeof CredentialClaims>;

export type IssuerPublicKey = CryptoKey | Uint8Array;

export async function loadIssuerPublicKey(jwkJson: string | undefined = process.env.ISSUER_PUBLIC_JWK): Promise<IssuerPublicKey> {
  if (!jwkJson) throw new Error('ISSUER_PUBLIC_JWK is not set');
  const jwk = JSON.parse(jwkJson) as JWK;
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || !jwk.x) throw new Error('ISSUER_PUBLIC_JWK must be an Ed25519 public JWK');
  if (jwk.d) throw new Error('ISSUER_PUBLIC_JWK holds a private key; give verification the public half only');
  return importJWK(jwk, 'EdDSA');
}

export type CredentialCheck = { ok: true; claims: CredentialClaims } | { ok: false; reason: string };

/**
 * Verifies the JWS and that it is the credential for `expectedNumber` (a valid JWS of another certificate,
 * copied onto this row, must not pass). Never throws: a bad credential is a result, not an error.
 */
export async function checkCredential(jws: string, expectedNumber: string, key: IssuerPublicKey): Promise<CredentialCheck> {
  let payload: Uint8Array;
  try {
    ({ payload } = await compactVerify(jws, key, { algorithms: ['EdDSA'] }));
  } catch (err) {
    return { ok: false, reason: `signature: ${(err as Error).message}` };
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return { ok: false, reason: 'payload is not JSON' };
  }
  const parsed = CredentialClaims.safeParse(json);
  if (!parsed.success) return { ok: false, reason: 'payload does not match the credential shape' };
  if (parsed.data.certificateNumber !== expectedNumber) {
    return { ok: false, reason: `credential is for ${parsed.data.certificateNumber}, not ${expectedNumber}` };
  }
  return { ok: true, claims: parsed.data };
}
