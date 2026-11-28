// Looks numbers up in the read model and checks each stored signature. Needs only this service's database.
import { inArray, sql } from 'drizzle-orm';
import { CERT_NUMBER_RE, type VerifyResult } from '@diva/contracts';
import { log, type Db } from '@diva/platform';
import { certStatus, partnerChecks } from './db/schema';
import { checkCredential, type IssuerPublicKey } from './domain/credential';
import { buildVerifyResult } from './domain/verify-result';

/** One result per number, in the order asked (repeats included). */
export async function verifyNumbers(db: Db, key: IssuerPublicKey, numbers: string[], now: Date = new Date()): Promise<VerifyResult[]> {
  const wanted = [...new Set(numbers.filter((n) => CERT_NUMBER_RE.test(n)))];
  const rows = wanted.length ? await db.select().from(certStatus).where(inArray(certStatus.certificateNumber, wanted)) : [];
  const answers = new Map<string, VerifyResult>();
  for (const row of rows) {
    const check = row.credentialJws ? await checkCredential(row.credentialJws, row.certificateNumber, key) : null;
    const { result, problem } = buildVerifyResult(row.certificateNumber, row, check, now);
    if (problem) log('verification').error('stored credential does not verify', { certificateNumber: row.certificateNumber, problem });
    answers.set(row.certificateNumber, result);
  }
  return numbers.map((n) => answers.get(n) ?? buildVerifyResult(n, null, null, now).result);
}

/** Remembers what a partner asked about, so they can be told if it is cancelled or replaced later. */
export async function recordPartnerChecks(db: Db, partnerId: string, results: VerifyResult[]): Promise<void> {
  const byNumber = new Map<string, boolean>();
  for (const r of results) {
    if (!CERT_NUMBER_RE.test(r.certificateNumber)) continue;
    byNumber.set(r.certificateNumber, r.status !== 'CANCELLED' && r.status !== 'REPLACED');
  }
  if (byNumber.size === 0) return;
  await db
    .insert(partnerChecks)
    // Sorted, so two overlapping requests of one partner lock rows in the same order and cannot deadlock.
    .values(
      [...byNumber]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([certificateNumber, sawNotFinal]) => ({ partnerId, certificateNumber, sawNotFinal })),
    )
    .onConflictDoUpdate({
      target: [partnerChecks.partnerId, partnerChecks.certificateNumber],
      set: { sawNotFinal: sql`${partnerChecks.sawNotFinal} OR excluded.saw_not_final`, lastCheckedAt: sql`now()` },
    });
}
