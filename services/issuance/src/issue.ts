// Signs, inserts and announces one certificate inside the caller's transaction.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { writeEvent, type Tx } from '@diva/platform';
import { certificates, type CertificateRow } from './db/schema';
import { formatCertificateNumber } from './domain/certificate';
import { signCredential, type IssuerKey } from './domain/credential';
import { newDownloadToken } from './domain/download';

export type NewCertificate = {
  batchId: string;
  candidateId: string;
  courseId: string;
  courseName: string;
  holderName: string;
  phone: string;
  ruleVersionId: string;
  correlationId: string;
  replacesNumber?: string;
};

async function nextSequence(tx: Tx): Promise<number> {
  const result = await tx.execute(sql`SELECT nextval('issuance.certificate_number_seq') AS n`);
  return Number((result.rows[0] as { n: string }).n);
}

/**
 * Returns null, without an event, when a unique rule says the certificate already exists
 * (same batch and candidate, or a valid certificate for that candidate and course).
 */
export async function insertCertificate(tx: Tx, issuer: IssuerKey, input: NewCertificate, now: Date): Promise<CertificateRow | null> {
  const certificateId = randomUUID();
  const claims = {
    certificateId,
    certificateNumber: formatCertificateNumber(now.getUTCFullYear(), await nextSequence(tx)),
    candidateId: input.candidateId,
    holderName: input.holderName,
    courseId: input.courseId,
    courseName: input.courseName,
    batchId: input.batchId,
    ruleVersionId: input.ruleVersionId,
    issuedAt: now.toISOString(),
  };
  const credentialJws = await signCredential(claims, issuer);
  const [row] = await tx
    .insert(certificates)
    .values({
      ...claims,
      issuedAt: now,
      phone: input.phone,
      status: 'VALID',
      version: 1,
      credentialJws,
      downloadToken: newDownloadToken(),
      correlationId: input.correlationId,
      replacesNumber: input.replacesNumber,
      deliveryState: 'PENDING',
    })
    .onConflictDoNothing()
    .returning();
  if (!row) return null;
  await writeEvent(tx, {
    type: 'CertificateIssued',
    aggregateId: certificateId,
    aggregateVersion: 1,
    correlationId: input.correlationId,
    payload: { ...claims, credentialJws, ...(input.replacesNumber ? { replaces: input.replacesNumber } : {}) },
  });
  return row;
}
