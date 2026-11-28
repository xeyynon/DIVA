// Signed credential: a compact JWS (EdDSA / Ed25519) over the CertificateIssued fields minus credentialJws.
// The private key comes from env ISSUER_PRIVATE_JWK (a JSON JWK); it never leaves this service.
import { CompactSign, importJWK, type JWK } from 'jose';
import { CertificateIssued } from '@diva/contracts';
import type { z } from 'zod';

/** What the issuer signs: the contract's CertificateIssued payload without credentialJws and replaces. */
export const CredentialClaims = CertificateIssued.omit({ credentialJws: true, replaces: true });
export type CredentialClaims = z.infer<typeof CredentialClaims>;

export const CREDENTIAL_TYP = 'diva-certificate+jws';

export type IssuerKey = { key: CryptoKey | Uint8Array; kid?: string };

export async function loadIssuerKey(jwkJson: string | undefined = process.env.ISSUER_PRIVATE_JWK): Promise<IssuerKey> {
  if (!jwkJson) throw new Error('ISSUER_PRIVATE_JWK is not set');
  const jwk = JSON.parse(jwkJson) as JWK;
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || !jwk.d) throw new Error('ISSUER_PRIVATE_JWK must be an Ed25519 private JWK');
  return { key: await importJWK(jwk, 'EdDSA'), kid: jwk.kid };
}

export async function signCredential(claims: CredentialClaims, issuer: IssuerKey): Promise<string> {
  // Parse first: only the contract's fields are signed, in a fixed order, and bad input fails here, not at verify time.
  const parsed = CredentialClaims.parse(claims);
  const payload = new TextEncoder().encode(JSON.stringify(parsed));
  return new CompactSign(payload)
    .setProtectedHeader({ alg: 'EdDSA', typ: CREDENTIAL_TYP, ...(issuer.kid ? { kid: issuer.kid } : {}) })
    .sign(issuer.key);
}

/** The public half of the issuer key, for GET /.well-known/jwks.json. Copies named fields only, never `d`. */
export function publicJwkOf(privateJwkJson: string): Record<string, unknown> {
  const jwk = JSON.parse(privateJwkJson) as JWK;
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, alg: 'EdDSA', use: 'sig', ...(jwk.kid ? { kid: jwk.kid } : {}) };
}
