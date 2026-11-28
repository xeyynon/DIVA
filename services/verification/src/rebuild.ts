// Throws the read model away and replays the issuance stream from the start, in one transaction: readers keep
// seeing the old answers until the rebuilt ones are committed. Partner data and webhook history are kept.
import type { Redis } from 'ioredis';
import { Envelope, EVENT_SCHEMAS, STREAMS } from '@diva/contracts';
import type { Db, Tx } from '@diva/platform';
import { certStatus } from './db/schema';
import { applyCancelled, applyIssued, applyReplaced } from './projection';

type Outcome = 'applied' | 'ignored' | 'invalid';

async function replay(tx: Tx, raw: string): Promise<Outcome> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return 'invalid';
  }
  const envelope = Envelope.safeParse(json);
  if (!envelope.success) return 'invalid';
  const { type, payload } = envelope.data;
  // Same rule as the live consumer: a payload that breaks the contract is skipped, not fatal.
  switch (type) {
    case 'CertificateIssued': {
      const p = EVENT_SCHEMAS.CertificateIssued.safeParse(payload);
      if (!p.success) return 'invalid';
      await applyIssued(tx, p.data, envelope.data);
      return 'applied';
    }
    case 'CertificateCancelled': {
      const p = EVENT_SCHEMAS.CertificateCancelled.safeParse(payload);
      if (!p.success) return 'invalid';
      await applyCancelled(tx, p.data, envelope.data);
      return 'applied';
    }
    case 'CertificateReplaced': {
      const p = EVENT_SCHEMAS.CertificateReplaced.safeParse(payload);
      if (!p.success) return 'invalid';
      await applyReplaced(tx, p.data, envelope.data);
      return 'applied';
    }
    default:
      return 'ignored';
  }
}

export async function rebuildReadModel(db: Db, redis: Redis, stream: string = STREAMS.issuance) {
  // An empty stream means the history is gone (wrong Redis, or lost data): do not wipe the answers for it.
  if ((await redis.xlen(stream)) === 0) throw new Error(`stream ${stream} is empty; the read model was not touched`);
  return db.transaction(async (tx) => {
    await tx.delete(certStatus);
    let from = '-';
    const count: Record<Outcome, number> = { applied: 0, ignored: 0, invalid: 0 };
    for (;;) {
      const entries = await redis.xrange(stream, from, '+', 'COUNT', 500);
      if (entries.length === 0) break;
      for (const [, fields] of entries) {
        count[await replay(tx, fields[fields.indexOf('envelope') + 1] ?? '')] += 1;
      }
      from = `(${entries[entries.length - 1]![0]}`;
    }
    return { applied: count.applied, invalid: count.invalid };
  });
}
