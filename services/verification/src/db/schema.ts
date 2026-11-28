// Tables of the verification service (schema `verification`). The SQL that creates them is in migrate.ts.
import { boolean, integer, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { CertificateStatus, PartnerWebhook } from '@diva/contracts';

const verification = pgSchema('verification');
const time = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Read model, built only from issuance events. It can be deleted and replayed (rebuild.ts). */
export const certStatus = verification.table('cert_status', {
  certificateNumber: text('certificate_number').primaryKey(),
  certificateId: text('certificate_id').notNull(),
  status: text('status').$type<CertificateStatus>().notNull(),
  statusVersion: integer('status_version').notNull(),
  statusAt: time('status_at').notNull(),
  replacedBy: text('replaced_by'),
  credentialJws: text('credential_jws'),
});

export const partners = verification.table('partners', {
  partnerId: text('partner_id').primaryKey(),
  name: text('name').notNull(),
  apiKeyHash: text('api_key_hash').notNull(),
  webhookUrl: text('webhook_url').notNull(),
  webhookSecret: text('webhook_secret').notNull(),
});

export const partnerChecks = verification.table(
  'partner_checks',
  {
    partnerId: text('partner_id').notNull(),
    certificateNumber: text('certificate_number').notNull(),
    /** True once the partner was told anything other than CANCELLED / REPLACED: they must hear about changes. */
    sawNotFinal: boolean('saw_not_final').notNull(),
    lastCheckedAt: time('last_checked_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.partnerId, t.certificateNumber] })],
);

export const webhookDeliveries = verification.table('webhook_deliveries', {
  webhookId: uuid('webhook_id').primaryKey(),
  partnerId: text('partner_id').notNull(),
  certificateNumber: text('certificate_number').notNull(),
  type: text('type').$type<PartnerWebhook['type']>().notNull(),
  replacedBy: text('replaced_by'),
  occurredAt: time('occurred_at').notNull(),
  status: text('status').$type<'PENDING' | 'DELIVERED' | 'FAILED'>().notNull(),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  queuedAt: time('queued_at'),
  deliveredAt: time('delivered_at'),
});
