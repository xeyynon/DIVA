// Writing events to the outbox and turning outbox rows into envelopes.
import { randomUUID } from 'node:crypto';
import { Envelope, EVENT_SCHEMAS, type EventPayload, type EventType, type ServiceName } from '@diva/contracts';
import type { Tx } from './db';
import { outbox } from './tables';

export type NewEvent<T extends EventType> = {
  type: T;
  aggregateId: string;
  aggregateVersion: number;
  payload: EventPayload<T>;
  correlationId: string;
};

export function isEventType(type: string): type is EventType {
  return Object.hasOwn(EVENT_SCHEMAS, type);
}

/**
 * Call inside your own transaction, next to the state change. Throws (so your transaction rolls back)
 * if the event does not match the contract. Returns the event_id.
 */
export async function writeEvent<T extends EventType>(tx: Tx, event: NewEvent<T>): Promise<string> {
  if (!isEventType(event.type)) throw new Error(`Unknown event type: ${event.type}`);
  const payload = EVENT_SCHEMAS[event.type].parse(event.payload);
  const eventId = randomUUID();
  Envelope.omit({ producer: true, occurred_at: true }).parse({
    event_id: eventId,
    type: event.type,
    aggregate_id: event.aggregateId,
    aggregate_version: event.aggregateVersion,
    correlation_id: event.correlationId,
    payload,
  });
  await tx.insert(outbox).values({
    eventId,
    type: event.type,
    aggregateId: event.aggregateId,
    aggregateVersion: event.aggregateVersion,
    payload,
    correlationId: event.correlationId,
  });
  return eventId;
}

export type OutboxRow = typeof outbox.$inferSelect;

export function toEnvelope(row: OutboxRow, producer: ServiceName): Envelope {
  return {
    event_id: row.eventId,
    type: row.type,
    aggregate_id: row.aggregateId,
    aggregate_version: row.aggregateVersion,
    occurred_at: row.occurredAt.toISOString(),
    correlation_id: row.correlationId,
    producer,
    payload: row.payload,
  };
}
