// What officers and the web app do with certificates: list, cancel, replace, send again.
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { CertificateView, JwtClaims, WithheldView } from '@diva/contracts';
import { HttpError, log, writeEvent, type Db, type Tx } from '@diva/platform';
import { batchSubmissions, certificates, deliveryResends, withheld, type CertificateRow } from './db/schema';
import { canSeeBatch } from './domain/certificate';
import { candidateLink } from './domain/download';
import type { IssuerKey } from './domain/credential';
import { insertCertificate } from './issue';

/**
 * `webUrl` adds candidateUrl, the holder's private link (token included). Pass it only when the caller is a
 * STATE_OFFICER: candidateLinkBase() decides.
 */
export function toView(row: CertificateRow, webUrl?: string): CertificateView {
  return {
    ...(webUrl ? { candidateUrl: candidateLink(webUrl, row.certificateNumber, row.downloadToken) } : {}),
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

/** The web address to build holder links with, for the one role that may see them. */
const candidateLinkBase = (user: JwtClaims, webUrl: string) => (user.role === 'STATE_OFFICER' ? webUrl : undefined);

async function userMaySeeBatch(db: Db, user: JwtClaims, batchId: string): Promise<boolean | 'unknown-batch'> {
  const [batch] = await db
    .select({ centreId: batchSubmissions.centreId, district: batchSubmissions.district })
    .from(batchSubmissions)
    .where(eq(batchSubmissions.batchId, batchId))
    .orderBy(desc(batchSubmissions.version))
    .limit(1);
  return batch ? canSeeBatch(user, batch) : 'unknown-batch';
}

/** False when issuance has not heard of the batch (nothing to show); 403 when it is not the caller's to see. */
async function mayList(db: Db, user: JwtClaims, batchId: string): Promise<boolean> {
  const allowed = await userMaySeeBatch(db, user, batchId);
  if (allowed === 'unknown-batch') return false; // not submitted yet, as far as issuance knows
  if (!allowed) throw new HttpError(403, 'FORBIDDEN', 'This batch belongs to another centre or district');
  return true;
}

/** Eligible candidates of the batch who got no certificate, with the certificate that stood in the way. */
export async function listWithheld(db: Db, user: JwtClaims, batchId: string): Promise<WithheldView[]> {
  if (!(await mayList(db, user, batchId))) return [];
  const rows = await db.select().from(withheld).where(eq(withheld.batchId, batchId)).orderBy(asc(withheld.candidateId));
  return rows.map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() }));
}

export async function listCertificates(
  db: Db,
  user: JwtClaims,
  batchId: string,
  webUrl: string,
): Promise<CertificateView[]> {
  if (!(await mayList(db, user, batchId))) return [];
  const rows = await db
    .select()
    .from(certificates)
    .where(eq(certificates.batchId, batchId))
    .orderBy(asc(certificates.certificateNumber));
  const base = candidateLinkBase(user, webUrl);
  return rows.map((row) => toView(row, base));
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
  input: { certificateId: string; reason: string; by: string; correlationId: string; webUrl: string },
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
    return toView(row, input.webUrl);
  });
}

/**
 * Puts a VALID certificate whose delivery FAILED back to PENDING; the delivery sweeper queues it again with a fresh
 * set of attempts and the same idempotency key. The row lock makes a second, simultaneous request a 409.
 */
export async function resendCertificate(
  db: Db,
  input: { certificateId: string; by: string; correlationId: string; webUrl: string },
): Promise<CertificateView> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(certificates)
      .where(eq(certificates.certificateId, input.certificateId))
      .for('update');
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'No such certificate');
    if (current.status !== 'VALID') {
      throw new HttpError(409, 'CONFLICT', `The certificate is ${current.status.toLowerCase()}; it cannot be sent again`);
    }
    if (current.deliveryState !== 'FAILED') {
      const why = current.deliveryState === 'PENDING' ? 'is still being delivered' : 'was already delivered';
      throw new HttpError(409, 'CONFLICT', `The certificate ${why}`);
    }
    await tx.insert(deliveryResends).values({
      certificateId: current.certificateId,
      requestedBy: input.by,
      correlationId: input.correlationId,
      failedAttempts: current.deliveryAttempts,
      failedError: current.deliveryError,
    });
    const [row] = await tx
      .update(certificates)
      .set({
        deliveryState: 'PENDING',
        deliveryAttempts: 0,
        deliveryInflight: null,
        deliveryError: null,
        deliveryQueuedAt: null,
        // Events of the new delivery carry the id of the request that asked for it.
        correlationId: input.correlationId,
      })
      .where(eq(certificates.certificateId, current.certificateId))
      .returning();
    log('issuance').info('delivery requested again', { certificateId: current.certificateId, by: input.by });
    return toView(row!, input.webUrl);
  });
}

/** Returns the new certificate. The old one is marked REPLACED and points to it, in the same transaction. */
export async function replaceCertificate(
  db: Db,
  issuer: IssuerKey,
  input: { certificateId: string; fullName?: string; reason: string; by: string; correlationId: string; webUrl: string },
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
    return toView(next, input.webUrl);
  });
}
