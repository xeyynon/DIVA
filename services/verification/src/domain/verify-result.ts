// Builds the public VerifyResult. Pure: the caller loads the read-model row and checks the credential.
import type { CertificateStatus, VerifyResult } from '@diva/contracts';
import type { CredentialCheck } from './credential';

const STARS = '***';

/**
 * "Ravi Kumar" -> "R*** K***". First character of each word (by code point, so non-Latin names work),
 * then a fixed number of stars so the length of the name is not leaked.
 */
export function maskName(fullName: string): string {
  return fullName
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .map((word) => `${Array.from(word)[0]}${STARS}`)
    .join(' ');
}

/** One row of the verification read model, as far as the answer needs it. */
export type CertStatusRow = {
  certificateNumber: string;
  status: CertificateStatus;
  replacedBy?: string | null;
};

export type BuildOutcome = { result: VerifyResult; problem?: string };

/**
 * Rules:
 *  - no row -> NOT_FOUND;
 *  - CANCELLED / REPLACED are reported as such whatever the signature says (never shown as valid);
 *  - VALID only when the stored credential verifies for this number; otherwise INVALID (no holder fields)
 *    and `problem` so the caller logs it.
 *  - displayed fields come from the verified credential, never from unsigned columns.
 */
export function buildVerifyResult(
  certificateNumber: string,
  row: CertStatusRow | null,
  check: CredentialCheck | null,
  now: Date,
): BuildOutcome {
  const checkedAt = now.toISOString();
  if (!row) return { result: { certificateNumber, status: 'NOT_FOUND', checkedAt } };

  const signed = check?.ok
    ? { holderNameMasked: maskName(check.claims.holderName), courseName: check.claims.courseName, issuedAt: check.claims.issuedAt }
    : {};

  if (row.status === 'VALID') {
    if (!check?.ok) {
      return {
        result: { certificateNumber, status: 'INVALID', checkedAt },
        problem: check ? check.reason : 'no credential stored',
      };
    }
    return { result: { certificateNumber, status: 'VALID', ...signed, checkedAt } };
  }

  return {
    result: {
      certificateNumber,
      status: row.status,
      ...signed,
      ...(row.status === 'REPLACED' && row.replacedBy ? { replacedBy: row.replacedBy } : {}),
      checkedAt,
    },
    ...(check && !check.ok ? { problem: check.reason } : {}),
  };
}
