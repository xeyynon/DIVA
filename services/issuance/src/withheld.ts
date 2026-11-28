// An eligible candidate whose id already holds a VALID certificate for the course gets no second one. That is
// recorded, so the state office can see it, above all when the two names differ: two people sharing an id.
import { and, eq } from 'drizzle-orm';
import { log, type Tx } from '@diva/platform';
import { certificates, withheld } from './db/schema';

export type Holder = { batchId: string; certificateNumber: string; holderName: string };

export async function validHolder(tx: Tx, candidateId: string, courseId: string): Promise<Holder | undefined> {
  const [holder] = await tx
    .select({
      batchId: certificates.batchId,
      certificateNumber: certificates.certificateNumber,
      holderName: certificates.holderName,
    })
    .from(certificates)
    .where(
      and(eq(certificates.candidateId, candidateId), eq(certificates.courseId, courseId), eq(certificates.status, 'VALID')),
    );
  return holder;
}

/** Call in the transaction that issues the batch. Handling the approval again records nothing twice. */
export async function recordWithheld(
  tx: Tx,
  batchId: string,
  candidate: { candidateId: string; fullName: string },
  holder: Holder,
): Promise<void> {
  await tx
    .insert(withheld)
    .values({
      batchId,
      candidateId: candidate.candidateId,
      fullName: candidate.fullName,
      existingCertificateNumber: holder.certificateNumber,
      existingHolderName: holder.holderName,
    })
    .onConflictDoNothing();
  log('issuance').warn('not issued: candidate already holds a valid certificate for this course', {
    batchId,
    candidateId: candidate.candidateId,
    certificateNumber: holder.certificateNumber,
  });
}
