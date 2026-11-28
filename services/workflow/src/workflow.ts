// Queue, decisions and history. A decision, its audit entry and its event share one transaction.
import { DecisionBody, type AuditEntry, type JwtClaims, type QueueItem, type WorkflowView } from '@diva/contracts';
import { HttpError, writeEvent, type Db, type Tx } from '@diva/platform';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { auditLog, batches, votes } from './db/schema';
import { decide, openStage, type StageName } from './domain/state';

type BatchRow = typeof batches.$inferSelect;

const HTTP_STATUS = { FORBIDDEN: 403, CONFLICT: 409, VALIDATION_FAILED: 422 } as const;

export async function getQueue(db: Db, user: JwtClaims): Promise<QueueItem[]> {
  const stage: StageName = user.role === 'STATE_OFFICER' ? 'STATE' : 'DISTRICT';
  let where;
  if (stage === 'STATE') {
    where = eq(batches.status, 'DISTRICT_APPROVED');
  } else {
    if (!user.district) throw new HttpError(403, 'FORBIDDEN', 'Your account has no district');
    where = and(eq(batches.status, 'SUBMITTED'), eq(batches.district, user.district));
  }
  const waiting = await db.select().from(batches).where(where).orderBy(asc(batches.submittedAt));
  if (waiting.length === 0) return [];
  const cast = await db
    .select()
    .from(votes)
    .where(and(eq(votes.stage, stage), inArray(votes.batchId, waiting.map((b) => b.batchId))));
  return waiting.map((b) => ({
    batchId: b.batchId,
    district: b.district,
    courseName: b.courseName,
    candidates: b.candidateCount,
    eligible: b.eligibleCount,
    stage,
    votes: cast.filter((v) => v.batchId === b.batchId && v.submissionVersion === b.submissionVersion).length,
    submittedAt: b.submittedAt.toISOString(),
    submissionVersion: b.submissionVersion,
  }));
}

const votesOf = (tx: Tx, batch: BatchRow) =>
  tx
    .select()
    .from(votes)
    .where(and(eq(votes.batchId, batch.batchId), eq(votes.submissionVersion, batch.submissionVersion)))
    .orderBy(asc(votes.votedAt));

export async function decideBatch(
  db: Db,
  input: { batchId: string; user: JwtClaims; body: z.infer<typeof DecisionBody>; correlationId: string },
): Promise<WorkflowView> {
  const { batchId, user, body, correlationId } = input;
  return db.transaction(async (tx) => {
    // Everyone deciding on this batch queues here, so each one sees the votes before theirs.
    const [batch] = await tx.select().from(batches).where(eq(batches.batchId, batchId)).for('update');
    if (!batch) throw new HttpError(404, 'NOT_FOUND', 'No such batch');

    const open = openStage(batch.status);
    const voterIds = (await votesOf(tx, batch)).filter((v) => v.stage === open).map((v) => v.officerId);
    const decision = decide({ status: batch.status, district: batch.district, voterIds }, user, body);
    // A decision made on an older submission must not count for this one. Someone who may not decide here
    // at all is still told only that.
    const seen = body.submissionVersion;
    const refused = !decision.ok && decision.code === 'FORBIDDEN';
    if (!refused && seen !== undefined && seen !== batch.submissionVersion) {
      throw new HttpError(409, 'CONFLICT', 'This batch was resubmitted after you opened it; reload');
    }
    if (!decision.ok) throw new HttpError(HTTP_STATUS[decision.code], decision.code, decision.message);

    const { submissionVersion, ruleVersionId, ruleVersion } = batch;
    const added = await tx
      .insert(votes)
      .values({ batchId, submissionVersion, stage: decision.stage, officerId: user.sub, action: body.action })
      .onConflictDoNothing()
      .returning();
    if (added.length === 0) throw new HttpError(409, 'CONFLICT', 'you already voted on this submission');
    await tx.insert(auditLog).values({
      batchId,
      submissionVersion,
      actorId: user.sub,
      action: body.action,
      stage: decision.stage,
      reason: body.reason?.trim() || null,
      ruleVersionId,
      ruleVersion,
    });

    if (decision.emit) {
      const eventVersion = batch.eventVersion + 1;
      await tx
        .update(batches)
        .set({ status: decision.status, eventVersion, updatedAt: sql`clock_timestamp()` })
        .where(eq(batches.batchId, batchId));
      const event = { aggregateId: batchId, aggregateVersion: eventVersion, correlationId };
      if (decision.emit === 'BatchDistrictApproved') {
        await writeEvent(tx, {
          ...event,
          type: decision.emit,
          payload: { batchId, approverIds: decision.approverIds },
        });
      } else if (decision.emit === 'BatchApproved') {
        const district = (await votesOf(tx, batch)).filter((v) => v.stage === 'DISTRICT' && v.action === 'approve');
        await writeEvent(tx, {
          ...event,
          type: decision.emit,
          payload: {
            batchId,
            submissionVersion,
            districtApproverIds: district.map((v) => v.officerId),
            stateApproverId: user.sub,
          },
        });
      } else {
        await writeEvent(tx, {
          ...event,
          type: decision.emit,
          payload: { batchId, stage: decision.stage, reason: decision.reason!, by: user.sub },
        });
      }
    }

    return {
      batchId,
      status: decision.status,
      votes: (await votesOf(tx, batch)).map((v) => ({ officerId: v.officerId, at: v.votedAt.toISOString() })),
    };
  });
}

function canSeeHistory(user: JwtClaims, batch: BatchRow): boolean {
  if (user.role === 'STATE_OFFICER') return true;
  if (user.role === 'DISTRICT_OFFICER') return batch.district === user.district;
  return user.role === 'CENTRE' && batch.centreId === user.centreId;
}

export async function getHistory(db: Db, batchId: string, user: JwtClaims): Promise<AuditEntry[]> {
  const [batch] = await db.select().from(batches).where(eq(batches.batchId, batchId));
  if (!batch) throw new HttpError(404, 'NOT_FOUND', 'No such batch');
  if (!canSeeHistory(user, batch)) throw new HttpError(403, 'FORBIDDEN', 'This batch is not yours to see');
  const entries = await db.select().from(auditLog).where(eq(auditLog.batchId, batchId)).orderBy(asc(auditLog.entryId));
  return entries.map((e) => ({
    at: e.at.toISOString(),
    actorId: e.actorId,
    action: e.action,
    stage: e.stage,
    ...(e.reason === null ? {} : { reason: e.reason }),
    ruleVersion: e.ruleVersion,
  }));
}
