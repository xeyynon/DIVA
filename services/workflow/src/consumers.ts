// BatchSubmitted -> this service's copy of the batch, open for district votes.
import type { EventHandlers } from '@diva/platform';
import { lt, sql } from 'drizzle-orm';
import { auditLog, batches } from './db/schema';

export const batchHandlers: EventHandlers = {
  BatchSubmitted: async (tx, event) => {
    const { payload, aggregate_version: submissionVersion } = event;
    const submittedAt = new Date(event.occurred_at);
    const latest = {
      centreId: payload.centreId,
      district: payload.district,
      courseId: payload.courseId,
      courseName: payload.courseName,
      ruleVersionId: payload.ruleVersionId,
      ruleVersion: payload.ruleVersion,
      candidateCount: payload.candidates.length,
      eligibleCount: payload.candidates.filter((c) => c.eligible).length,
      status: 'SUBMITTED' as const,
      submissionVersion,
      submittedAt,
    };
    // A late copy of an older submission must not reopen or overwrite a newer one.
    await tx
      .insert(batches)
      .values({ batchId: payload.batchId, ...latest })
      .onConflictDoUpdate({
        target: batches.batchId,
        set: { ...latest, updatedAt: sql`clock_timestamp()` },
        setWhere: lt(batches.submissionVersion, submissionVersion),
      });
    // Every submission goes into the history, also one that has since been replaced.
    await tx
      .insert(auditLog)
      .values({
        batchId: payload.batchId,
        submissionVersion,
        actorId: payload.submittedBy,
        action: 'submit',
        stage: 'CENTRE',
        ruleVersionId: payload.ruleVersionId,
        ruleVersion: payload.ruleVersion,
        at: submittedAt,
      })
      .onConflictDoNothing();
  },
};
