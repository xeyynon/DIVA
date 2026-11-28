// The batch service's own tables. outbox and inbox are created by the database init, not here.
// After a change: npm run db:generate -w @diva/batch
import type { BatchStatus } from '@diva/contracts';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// Not exported: the schema already exists, so drizzle-kit must not generate CREATE SCHEMA.
const batchSchema = pgSchema('batch');

const at = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const courses = batchSchema.table('courses', {
  courseId: text('course_id').primaryKey(),
  name: text('name').notNull(),
});

/** Append-only (a trigger refuses UPDATE and DELETE): a decision's rule version never changes under it. */
export const ruleVersions = batchSchema.table(
  'rule_versions',
  {
    ruleVersionId: uuid('rule_version_id').primaryKey(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.courseId),
    version: integer('version').notNull(),
    minAttendancePct: doublePrecision('min_attendance_pct').notNull(),
    minMarks: doublePrecision('min_marks').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: at('created_at'),
  },
  (t) => [unique('rule_versions_course_version').on(t.courseId, t.version)],
);

export const batches = batchSchema.table(
  'batches',
  {
    batchId: uuid('batch_id').primaryKey(),
    centreId: text('centre_id').notNull(),
    district: text('district').notNull(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.courseId),
    /** The rule version the stored candidate decisions were made under. */
    ruleVersionId: uuid('rule_version_id')
      .notNull()
      .references(() => ruleVersions.ruleVersionId),
    status: text('status').$type<BatchStatus>().notNull(),
    /** aggregate_version of this service's latest BatchSubmitted; 0 before the first submit. */
    submissionVersion: integer('submission_version').notNull().default(0),
    /** aggregate_version of the latest workflow event applied. The workflow service's own sequence. */
    workflowVersion: integer('workflow_version').notNull().default(0),
    lastReason: text('last_reason'),
    createdBy: text('created_by').notNull(),
    createdAt: at('created_at'),
    updatedAt: at('updated_at'),
  },
  (t) => [index('batches_centre').on(t.centreId), index('batches_district_status').on(t.district, t.status)],
);

export const candidates = batchSchema.table(
  'candidates',
  {
    batchId: uuid('batch_id')
      .notNull()
      .references(() => batches.batchId),
    candidateId: text('candidate_id').notNull(),
    /** Order in the sheet. */
    position: integer('position').notNull(),
    fullName: text('full_name').notNull(),
    phone: text('phone').notNull(),
    attendancePct: doublePrecision('attendance_pct').notNull(),
    marks: doublePrecision('marks').notNull(),
    eligible: boolean('eligible').notNull(),
    reasons: jsonb('reasons').$type<string[]>().notNull(),
  },
  (t) => [primaryKey({ name: 'candidates_pk', columns: [t.batchId, t.candidateId] })],
);
