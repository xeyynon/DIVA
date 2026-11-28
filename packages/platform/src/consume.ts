// Redis Stream -> your handler, exactly once in effect.
//  - one transaction per event: inbox insert first, then your handler; a duplicate is skipped;
//  - a handler that throws rolls back and the event stays unacked; it is retried every retryMs;
//  - events left unacked by a crashed process are claimed once idle for claimIdleMs (30 s);
//  - an event that can never be valid (bad envelope or payload) goes to DEAD_STREAM, not lost.
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Envelope, EVENT_SCHEMAS, SUBSCRIPTIONS, type EventPayload, type EventType, type ServiceName } from '@diva/contracts';
import type { Db, Tx } from './db';
import { isEventType } from './events';
import { correlation, log } from './log';
import { getRedis } from './redis';
import { inbox } from './tables';

export type EventHandler<T extends EventType> = (
  tx: Tx,
  envelope: Omit<Envelope, 'type' | 'payload'> & { type: T; payload: EventPayload<T> },
) => Promise<void>;

export type EventHandlers = { [T in EventType]?: EventHandler<T> };

export const DEAD_STREAM = 'diva.events.dead';

export type Outcome =
  | { kind: 'handled' | 'duplicate' | 'ignored' }
  | { kind: 'invalid'; reason: string };

/** Handles one stream message. Throws if the handler or the database fails: then do not XACK. */
export async function processMessage(
  db: Db,
  service: string,
  handlers: EventHandlers,
  raw: string,
): Promise<Outcome> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { kind: 'invalid', reason: 'not JSON' };
  }
  const envelope = Envelope.safeParse(json);
  if (!envelope.success) return { kind: 'invalid', reason: `bad envelope: ${envelope.error.message}` };
  const { type } = envelope.data;
  // Streams carry every event of a producer; types without a handler are not this service's business.
  if (!isEventType(type) || !Object.hasOwn(handlers, type)) return { kind: 'ignored' };
  const payload = EVENT_SCHEMAS[type].safeParse(envelope.data.payload);
  if (!payload.success) return { kind: 'invalid', reason: `bad ${type} payload: ${payload.error.message}` };

  const event = { ...envelope.data, type, payload: payload.data };
  const handler = handlers[type] as EventHandler<EventType>;
  return correlation.run({ correlationId: event.correlation_id }, async () => {
    const outcome = await db.transaction(async (tx): Promise<Outcome> => {
      const fresh = await tx
        .insert(inbox)
        .values({ consumer: service, eventId: event.event_id })
        .onConflictDoNothing()
        .returning({ eventId: inbox.eventId });
      if (fresh.length === 0) return { kind: 'duplicate' };
      await handler(tx, event);
      return { kind: 'handled' };
    });
    // Logged after the commit, with the correlation id: one request can be followed across services.
    log(service).info(outcome.kind === 'duplicate' ? 'duplicate event skipped' : 'event handled', {
      type,
      event_id: event.event_id,
      aggregate_id: event.aggregate_id,
    });
    return outcome;
  });
}

type Entry = [id: string, fields: string[] | null];
type StreamReply = [stream: string, entries: Entry[]][] | null;

export type ConsumeOptions = {
  db: Db;
  service: ServiceName;
  handlers: EventHandlers;
  /** Tests shorten these. */
  retryMs?: number;
  claimIdleMs?: number;
  claimEveryMs?: number;
  blockMs?: number;
};

export function consume({
  db,
  service,
  handlers,
  retryMs = 2000,
  claimIdleMs = 30_000,
  claimEveryMs = 5000,
  blockMs = 1000,
}: ConsumeOptions) {
  const streams = SUBSCRIPTIONS[service];
  if (!streams) throw new Error(`${service} has no subscriptions in the contract`);
  const group = service;
  const consumer = `${service}-${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const redis = getRedis().duplicate(); // XREADGROUP BLOCK would stall the shared client
  redis.on('error', (err) => log(service).warn('redis connection error', { error: err.message }));
  const logger = log(service);
  let stopped = false;

  async function handle(stream: string, [id, fields]: Entry) {
    if (stopped) return;
    if (!fields) {
      await redis.xack(stream, group, id); // the entry was deleted from the stream
      return;
    }
    const raw = fields[fields.indexOf('envelope') + 1] ?? '';
    try {
      const outcome = await processMessage(db, service, handlers, raw);
      if (outcome.kind === 'invalid') {
        await redis.xadd(DEAD_STREAM, '*', 'consumer', service, 'stream', stream, 'reason', outcome.reason, 'envelope', raw);
        logger.error('event moved to the dead-letter stream', { stream, id, reason: outcome.reason });
      }
      await redis.xack(stream, group, id);
    } catch (err) {
      logger.warn('event not processed, will retry', { stream, id, error: (err as Error).message });
    }
  }

  async function ensureGroups() {
    for (const stream of streams) {
      try {
        // From '0': events published before this consumer first started are processed too.
        await redis.xgroup('CREATE', stream, group, '0', 'MKSTREAM');
      } catch (err) {
        if (!(err as Error).message.startsWith('BUSYGROUP')) throw err;
      }
    }
  }

  /** Retries this consumer's own unacked events, page by page so a stuck one cannot starve the rest. */
  async function retryPending() {
    for (const stream of streams) {
      let after = '0';
      while (!stopped) {
        const reply = (await redis.xreadgroup(
          'GROUP', group, consumer, 'COUNT', 100, 'STREAMS', stream, after,
        )) as StreamReply;
        const entries = reply?.[0]?.[1] ?? [];
        if (entries.length === 0) break;
        for (const entry of entries) await handle(stream, entry);
        after = entries[entries.length - 1]![0];
      }
    }
  }

  /** Takes over events that another consumer read and never acked (it crashed). */
  async function claimAbandoned() {
    for (const stream of streams) {
      let cursor = '0-0';
      do {
        const [next, entries] = (await redis.xautoclaim(
          stream, group, consumer, claimIdleMs, cursor, 'COUNT', 100,
        )) as [string, Entry[]];
        for (const entry of entries) await handle(stream, entry);
        cursor = next;
      } while (cursor !== '0-0' && !stopped);
    }
  }

  const loop = (async () => {
    let ready = false;
    let lastRetry = 0;
    let lastClaim = 0;
    while (!stopped) {
      try {
        if (!ready) {
          await ensureGroups();
          ready = true;
        }
        if (Date.now() - lastClaim >= claimEveryMs) {
          lastClaim = Date.now();
          await claimAbandoned();
        }
        if (Date.now() - lastRetry >= retryMs) {
          lastRetry = Date.now();
          await retryPending();
        }
        if (stopped) break;
        const reply = (await redis.xreadgroup(
          'GROUP', group, consumer, 'COUNT', 10, 'BLOCK', Math.min(blockMs, retryMs),
          'STREAMS', ...streams, ...streams.map(() => '>'),
        )) as StreamReply;
        for (const [stream, entries] of reply ?? []) {
          for (const entry of entries) await handle(stream, entry);
        }
      } catch (err) {
        if (stopped) break;
        if ((err as Error).message.includes('NOGROUP')) ready = false;
        logger.warn('consumer loop failed, will retry', { error: (err as Error).message });
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  })();

  return {
    /** Finishes the event in hand, then disconnects. Unacked events are picked up after a restart. */
    async stop() {
      stopped = true;
      // If Redis is down the pending command never returns by itself.
      const force = setTimeout(() => redis.disconnect(), blockMs + 2000);
      await loop;
      clearTimeout(force);
      redis.disconnect();
    },
  };
}
