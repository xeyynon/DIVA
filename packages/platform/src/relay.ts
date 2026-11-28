// Outbox -> Redis Stream. At-least-once: if the process dies after XADD and before the commit,
// the rows are published again and consumers drop the duplicates through their inbox.
import { STREAMS, type ServiceName } from '@diva/contracts';
import { asc, inArray, isNull } from 'drizzle-orm';
import type { Db } from './db';
import { toEnvelope } from './events';
import { log } from './log';
import { getRedis } from './redis';
import { outbox } from './tables';

export type Producer = keyof typeof STREAMS;

const BATCH_SIZE = 100;

type Publish = (stream: string, envelopeJson: string) => Promise<unknown>;

/**
 * Publishes one batch of unpublished rows and returns how many. The row locks are held until
 * published_at is committed, so a second relay skips these rows instead of sending them too.
 */
export async function publishBatch(db: Db, service: Producer, publish: Publish): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(outbox)
      .where(isNull(outbox.publishedAt))
      .orderBy(asc(outbox.occurredAt), asc(outbox.aggregateVersion))
      .limit(BATCH_SIZE)
      .for('update', { skipLocked: true });
    if (rows.length === 0) return 0;
    for (const row of rows) {
      await publish(STREAMS[service], JSON.stringify(toEnvelope(row, service as ServiceName)));
    }
    await tx
      .update(outbox)
      .set({ publishedAt: new Date() })
      .where(inArray(outbox.eventId, rows.map((r) => r.eventId)));
    return rows.length;
  });
}

export function startRelay({ db, service, pollMs = 200 }: { db: Db; service: Producer; pollMs?: number }) {
  const redis = getRedis();
  const publish: Publish = (stream, json) => redis.xadd(stream, '*', 'envelope', json);
  let stopped = false;
  let wake: (() => void) | undefined;

  const loop = (async () => {
    while (!stopped) {
      let sent = 0;
      let wait = pollMs;
      try {
        sent = await publishBatch(db, service, publish);
      } catch (err) {
        log(service).warn('outbox relay failed, will retry', { error: (err as Error).message });
        wait = 1000;
      }
      if (sent === BATCH_SIZE || stopped) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  })();

  return {
    async stop() {
      stopped = true;
      wake?.();
      await loop;
    },
  };
}
