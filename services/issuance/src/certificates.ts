// What officers and the web app do with certificates: list, cancel, replace.
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { CertificateView, JwtClaims } from '@diva/contracts';
import { HttpError, writeEvent, type Db, type Tx } from '@diva/platform';
import { batchSubmissions, certificates, type CertificateRow } from './db/schema';
import { canSeeBatch } from './domain/certificate';
import type { IssuerKey } from './domain/credential';
import { insertCertificate } from './issue';

export function toView(row: CertificateRow): CertificateView {
  return {
    certificateId: row.certificateId,
    certificateNumber: row.certificateNumber,
    candidateId: row.candidateId,
    holderName: row.holderName,
    courseName: row.courseName,
    batchId: row.batchId,
    status: row.status,
    delivery: row.deliveryState,
    issuedAt: row.issuedAt.toISOString(),
    ...(row.replacedByNumber ? { replacedBy: row.replacedByNumber } : {}),
  };
}

async function userMaySeeBatch(db: Db, user: JwtClaims, batchId: string): Promise<boolean | 'unknown-batch'> {
  const [batch] = await db
    .select({ centreId: batchSubmissions.centreId, district: batchSubmissions.district })
    .from(batchSubmissions)
    .where(eq(batchSubmissions.batchId, batchId))
    .orderBy(desc(batchSubmissions.version))
    .limit(1);
  return batch ? canSeeBatch(user, batch) : 'unknown-batch';
}

export async function listCertificates(db: Db, user: JwtClaims, batchId: string): Promise<CertificateView[]> {
  const allowed = await userMaySeeBatch(db, user, batchId);
  if (allowed === 'unknown-batch') return []; // not submitted yet, as far as issuance knows
  if (!allowed) throw new HttpError(403, 'FORBIDDEN', 'This batch belongs to another centre or district');
  const rows = await db
    .select()
    .from(certificates)
    .where(eq(certificates.batchId, batchId))
    .orderBy(asc(certificates.certificateNumber));
  return rows.map(toView);
}

/** Moves a VALID certificate to its final status, or says why it cannot. The row stays locked until commit. */
async function retire(tx: Tx, certificateId: string, status: 'CANCELLED' | 'REPLACED', reason: string, by: string) {
  const [current] = await tx.select().from(certificates).where(eq(certificates.certificateId, certificateId)).for('update');
  if (!current) throw new HttpError(404, 'NOT_FOUND', 'No such certificate');
  if (current.status !== 'VALID') throw new HttpError(409, 'CONFLICT', `The certificate is already ${current.status.toLowerCase()}`);
  const [row] = await tx
    .update(certificates)
    .set({ status, statusReason: reason, statusBy: by, statusAt: sql`now()`, version: sql`${certificates.version} + 1` })
    .where(eq(certificates.certificateId, certificateId))
    .returning();
  return row!;
}

export async function cancelCertificate(
  db: Db,
  input: { certificateId: string; reason: string; by: string; correlationId: string },
): Promise<CertificateView> {
  return db.transaction(async (tx) => {
    const row = await retire(tx, input.certificateId, 'CANCELLED', input.reason, input.by);
    await writeEvent(tx, {
      type: 'CertificateCancelled',
      aggregateId: row.certificateId,
      aggregateVersion: row.version,
      correlationId: input.correlationId,
      payload: {
        certificateId: row.certificateId,
        certificateNumber: row.certificateNumber,
        reason: input.reason,
        cancelledBy: input.by,
      },
    });
    return toView(row);
  });
}

/** Returns the new certificate. The old one is marked REPLACED and points to it, in the same transaction. */
export async function replaceCertificate(
  db: Db,
  issuer: IssuerKey,
  input: { certificateId: string; fullName?: string; reason: string; by: string; correlationId: string },
  now: Date = new Date(),
): Promise<CertificateView> {
  return db.transaction(async (tx) => {
    // Retire first: only then may a second certificate for this candidate and course become VALID.
    const old = await retire(tx, input.certificateId, 'REPLACED', input.reason, input.by);
    const next = await insertCertificate(
      tx,
      issuer,
      {
        batchId: old.batchId,
        candidateId: old.candidateId,
        courseId: old.courseId,
        courseName: old.courseName,
        holderName: input.fullName ?? old.holderName,
        phone: old.phone,
        ruleVersionId: old.ruleVersionId,
        correlationId: input.correlationId,
        replacesNumber: old.certificateNumber,
      },
      now,
    );
    if (!next) throw new HttpError(409, 'CONFLICT', 'A valid certificate already exists for this candidate and course');
    await tx
      .update(certificates)
      .set({ replacedByNumber: next.certificateNumber })
      .where(and(eq(certificates.certificateId, old.certificateId), eq(certificates.status, 'REPLACED')));
    await writeEvent(tx, {
      type: 'CertificateReplaced',
      aggregateId: old.certificateId,
      aggregateVersion: old.version,
      correlationId: input.correlationId,
      payload: {
        certificateId: old.certificateId,
        certificateNumber: old.certificateNumber,
        replacedByCertificateId: next.certificateId,
        replacedByNumber: next.certificateNumber,
        reason: input.reason,
      },
    });
    return toView(next);
  });
}
