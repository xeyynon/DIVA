// The workflow service's own tables. outbox and inbox are created by the database init, not here.
// After a change: npm run db:generate -w @diva/workflow
import type { BatchStatus } from '@diva/contracts';
import { sql } from 'drizzle-orm';
import { bigserial, index, integer, pgSchema, text, timestamp, unique, uniqueIndex } from 'drizzle-orm/pg-core';

// Not exported: the schema already exists, so drizzle-kit must not generate CREATE SCHEMA.
const workflowSchema = pgSchema('workflow');

// clock_timestamp(), not now(): a vote that waited for the row lock is stamped when it was written.
const stamp = (name: string) => timestamp(name, { withTimezone: true }).notNull().default(sql`clock_timestamp()`);

/** This service's copy of each submitted batch, built from BatchSubmitted. No candidate data. */
export const batches = workflowSchema.table(
  'batches',
  {
    batchId: text('batch_id').primaryKey(),
    centreId: text('centre_id').notNull(),
    district: text('district').notNull(),
    courseId: text('course_id').notNull(),
    courseName: text('course_name').notNull(),
    ruleVersionId: text('rule_version_id').notNull(),
    ruleVersion: integer('rule_version').notNull(),
    candidateCount: integer('candidate_count').notNull(),
    eligibleCount: integer('eligible_count').notNull(),
    status: text('status').$type<BatchStatus>().notNull(),
    /** aggregate_version of the latest BatchSubmitted applied. The batch service's sequence. */
    submissionVersion: integer('submission_version').notNull(),
    /** aggregate_version of this service's latest event about the batch. */
    eventVersion: integer('event_version').notNull().default(0),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull(),
    updatedAt: stamp('updated_at'),
  },
  (t) => [index('batches_district_status').on(t.district, t.status), index('batches_status').on(t.status)],
);

export const votes = workflowSchema.table(
  'votes',
  {
    batchId: text('batch_id')
      .notNull()
      .references(() => batches.batchId),
    submissionVersion: integer('submission_version').notNull(),
    stage: text('stage').notNull(),
    officerId: text('officer_id').notNull(),
    action: text('action').notNull(),
    votedAt: stamp('voted_at'),
  },
  (t) => [unique('votes_one_per_officer').on(t.batchId, t.submissionVersion, t.stage, t.officerId)],
);

/** Append-only (a trigger refuses changes): who did what, when, and under which rule version. */
export const auditLog = workflowSchema.table(
  'audit_log',
  {
    entryId: bigserial('entry_id', { mode: 'number' }).primaryKey(),
    batchId: text('batch_id').notNull(),
    submissionVersion: integer('submission_version').notNull(),
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    stage: text('stage').notNull(),
    reason: text('reason'),
    ruleVersionId: text('rule_version_id').notNull(),
    ruleVersion: integer('rule_version').notNull(),
    at: stamp('at'),
  },
  (t) => [
    index('audit_log_batch').on(t.batchId),
    uniqueIndex('audit_log_one_submission')
      .on(t.batchId, t.submissionVersion)
      .where(sql`action = 'submit'`),
  ],
);
