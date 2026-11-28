// Pure issuance rules: numbering, who gets a certificate, who may see a batch. No database imports.
import { CERT_NUMBER_RE, type CandidateDecision, type JwtClaims } from '@diva/contracts';

/** DIVA-<year>-<6 digits>. One sequence serves all years, so a number is never reused. */
export function formatCertificateNumber(year: number, seq: number): string {
  const number = `DIVA-${year}-${String(seq).padStart(6, '0')}`;
  if (!Number.isInteger(seq) || seq < 1 || !CERT_NUMBER_RE.test(number)) {
    throw new Error(`certificate number out of range: year ${year}, sequence ${seq}`);
  }
  return number;
}

/** Eligible candidates only, each candidate id once (the first eligible row wins). */
export function eligibleCandidates(candidates: CandidateDecision[]): CandidateDecision[] {
  const seen = new Set<string>();
  return candidates.filter((c) => {
    if (c.eligible !== true || seen.has(c.candidateId)) return false;
    seen.add(c.candidateId);
    return true;
  });
}

/**
 * Who may list a batch's certificates (names are personal data): the state office and quality reviewers see all,
 * a centre only its own batches, a district officer only their district.
 */
export function canSeeBatch(user: JwtClaims, batch: { centreId: string; district: string }): boolean {
  switch (user.role) {
    case 'STATE_OFFICER':
    case 'QUALITY_REVIEWER':
      return true;
    case 'CENTRE':
      return !!user.centreId && user.centreId === batch.centreId;
    case 'DISTRICT_OFFICER':
      return !!user.district && user.district === batch.district;
    default:
      return false;
  }
}
