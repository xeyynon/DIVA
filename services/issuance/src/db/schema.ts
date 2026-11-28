// Tables of the issuance service (schema `issuance`). The SQL that creates them is in migrate.ts.
// outbox and inbox are created by the database init (platform), not here.
import { integer, jsonb, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { CandidateDecision, CertificateStatus } from '@diva/contracts';

const issuance = pgSchema('issuance');
const time = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Every submitted version of a batch is kept, so an approval always finds exactly the list it approved. */
export const batchSubmissions = issuance.table(
  'batch_submissions',
  {
    batchId: text('batch_id').notNull(),
    version: integer('version').notNull(),
    centreId: text('centre_id').notNull(),
    district: text('district').notNull(),
    courseId: text('course_id').notNull(),
    courseName: text('course_name').notNull(),
    ruleVersionId: text('rule_version_id').notNull(),
    candidates: jsonb('candidates').$type<CandidateDecision[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.batchId, t.version] })],
);

export type DeliveryState = 'PENDING' | 'DELIVERED_WHATSAPP' | 'DELIVERED_SMS' | 'FAILED';

export const certificates = issuance.table('certificates', {
  certificateId: uuid('certificate_id').primaryKey(),
  certificateNumber: text('certificate_number').notNull(),
  batchId: text('batch_id').notNull(),
  candidateId: text('candidate_id').notNull(),
  courseId: text('course_id').notNull(),
  courseName: text('course_name').notNull(),
  holderName: text('holder_name').notNull(),
  phone: text('phone').notNull(),
  ruleVersionId: text('rule_version_id').notNull(),
  status: text('status').$type<CertificateStatus>().notNull(),
  version: integer('version').notNull(), // aggregate_version of this certificate's last event
  issuedAt: time('issued_at').notNull(),
  credentialJws: text('credential_jws').notNull(),
  /** Opens this certificate's PDF without a login; only ever sent to the holder's phone. */
  downloadToken: text('download_token').notNull(),
  correlationId: text('correlation_id').notNull(),
  replacesNumber: text('replaces_number'),
  replacedByNumber: text('replaced_by_number'),
  statusReason: text('status_reason'),
  statusBy: text('status_by'),
  statusAt: time('status_at'),
  deliveryState: text('delivery_state').$type<DeliveryState>().notNull(),
  deliveryAttempts: integer('delivery_attempts').notNull().default(0),
  deliveryInflight: text('delivery_inflight').$type<'whatsapp' | 'sms'>(),
  deliveryError: text('delivery_error'),
  deliveryQueuedAt: time('delivery_queued_at'),
});
export type CertificateRow = typeof certificates.$inferSelect;

export const withheld = issuance.table(
  'withheld',
  {
    batchId: text('batch_id').notNull(),
    candidateId: text('candidate_id').notNull(),
    fullName: text('full_name').notNull(),
    existingCertificateNumber: text('existing_certificate_number').notNull(),
    existingHolderName: text('existing_holder_name').notNull(),
    recordedAt: time('recorded_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.batchId, t.candidateId] })],
);

export const deliveryResends = issuance.table('delivery_resends', {
  certificateId: uuid('certificate_id').notNull(),
  requestedBy: text('requested_by').notNull(),
  requestedAt: time('requested_at').notNull().defaultNow(),
  correlationId: text('correlation_id').notNull(),
  failedAttempts: integer('failed_attempts').notNull(),
  failedError: text('failed_error'),
});
