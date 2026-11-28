// Outbox and inbox. docker/postgres/per-database.sql creates both tables in every service schema,
// so services never create or migrate them: the factories are only for querying.
import { sql } from 'drizzle-orm';
import { integer, jsonb, pgSchema, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { DbSchema } from './db';

const outboxColumns = () => ({
  eventId: uuid('event_id').primaryKey(),
  type: text('type').notNull(),
  aggregateId: text('aggregate_id').notNull(),
  aggregateVersion: integer('aggregate_version').notNull(),
  payload: jsonb('payload').notNull(),
  correlationId: text('correlation_id').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  publishedAt: timestamp('published_at', { withTimezone: true }),
});

const inboxColumns = () => ({
  consumer: text('consumer').notNull(),
  eventId: uuid('event_id').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
});

export function outboxTable(schema: DbSchema) {
  return pgSchema(schema).table('outbox', outboxColumns());
}

export function inboxTable(schema: DbSchema) {
  return pgSchema(schema).table('inbox', inboxColumns(), (t) => [unique().on(t.consumer, t.eventId)]);
}

// Unqualified versions for the library itself: each service's search_path is its own schema.
export const outbox = pgTable('outbox', outboxColumns());
export const inbox = pgTable('inbox', inboxColumns(), (t) => [unique().on(t.consumer, t.eventId)]);
