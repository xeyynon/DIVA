// Events issuance consumes: BatchSubmitted (keep the candidate list) and BatchApproved (issue certificates).
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { log, type EventHandlers } from '@diva/platform';
import { batchSubmissions, certificates } from './db/schema';
import { eligibleCandidates } from './domain/certificate';
import type { IssuerKey } from './domain/credential';
import { insertCertificate } from './issue';
import { recordWithheld, validHolder } from './withheld';

export function issuanceHandlers(deps: { issuer: IssuerKey; now?: () => Date }): EventHandlers {
  const now = deps.now ?? (() => new Date());
  return {
    BatchSubmitted: async (tx, event) => {
      const p = event.payload;
      await tx
        .insert(batchSubmissions)
        .values({
          batchId: p.batchId,
          version: event.aggregate_version,
          centreId: p.centreId,
          district: p.district,
          courseId: p.courseId,
          courseName: p.courseName,
          ruleVersionId: p.ruleVersionId,
          candidates: p.candidates,
        })
        .onConflictDoNothing();
    },

    BatchApproved: async (tx, event) => {
      const { batchId, submissionVersion } = event.payload;
      const [submission] = await tx
        .select()
        .from(batchSubmissions)
        .where(and(eq(batchSubmissions.batchId, batchId), eq(batchSubmissions.version, submissionVersion)));
      // The two events travel on different streams. Throwing leaves this one unacked, so it is retried.
      if (!submission) throw new Error(`BatchSubmitted version ${submissionVersion} of batch ${batchId} has not arrived yet`);

      const eligible = eligibleCandidates(submission.candidates);
      if (eligible.length === 0) return;
      // Skip what already exists before drawing numbers; the unique indexes still guard against races.
      const existing = await tx
        .select({
          batchId: certificates.batchId,
          candidateId: certificates.candidateId,
          certificateNumber: certificates.certificateNumber,
          holderName: certificates.holderName,
        })
        .from(certificates)
        .where(
          and(
            inArray(certificates.candidateId, eligible.map((c) => c.candidateId)),
            or(
              and(eq(certificates.batchId, batchId), isNull(certificates.replacesNumber)),
              and(eq(certificates.courseId, submission.courseId), eq(certificates.status, 'VALID')),
            ),
          ),
        );
      // Certified by this batch already (the approval is being handled again), or by another one.
      const issuedHere = new Set(existing.filter((e) => e.batchId === batchId).map((e) => e.candidateId));
      const heldElsewhere = new Map(existing.filter((e) => e.batchId !== batchId).map((e) => [e.candidateId, e]));
      const issuedAt = now();
      let issued = 0;
      for (const candidate of eligible) {
        if (issuedHere.has(candidate.candidateId)) continue;
        const holder = heldElsewhere.get(candidate.candidateId);
        if (holder) {
          await recordWithheld(tx, batchId, candidate, holder);
          continue;
        }
        const row = await insertCertificate(
          tx,
          deps.issuer,
          {
            batchId,
            candidateId: candidate.candidateId,
            courseId: submission.courseId,
            courseName: submission.courseName,
            holderName: candidate.fullName,
            phone: candidate.phone,
            ruleVersionId: submission.ruleVersionId,
            correlationId: event.correlation_id,
          },
          issuedAt,
        );
        if (row) {
          issued += 1;
          continue;
        }
        // Another approval certified this candidate while we were issuing; its transaction has committed by now.
        const other = await validHolder(tx, candidate.candidateId, submission.courseId);
        if (other && other.batchId !== batchId) await recordWithheld(tx, batchId, candidate, other);
        else log('issuance').warn('not issued: a certificate already exists', { batchId, candidateId: candidate.candidateId });
      }
      log('issuance').info('batch issued', { batchId, submissionVersion, eligible: eligible.length, issued });
    },
  };
}
