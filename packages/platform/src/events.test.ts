import { Envelope } from '@diva/contracts';
import { describe, expect, it } from 'vitest';
import { toEnvelope, writeEvent, type OutboxRow } from './events';
import { fakeDb } from './testing/fake-db';

const payload = { batchId: 'b1', approverIds: ['officer-a', 'officer-b'] };
const event = {
  type: 'BatchDistrictApproved' as const,
  aggregateId: 'b1',
  aggregateVersion: 2,
  payload,
  correlationId: 'corr-1',
};

describe('writeEvent', () => {
  it('writes a contract-valid event to the outbox, without fields the contract does not name', async () => {
    const { db, committed } = fakeDb();
    const id = await db.transaction((tx) =>
      writeEvent(tx, { ...event, payload: { ...payload, internalNote: 'x' } as typeof payload }),
    );
    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatchObject({ eventId: id, type: 'BatchDistrictApproved', aggregateVersion: 2 });
    expect(committed[0]!.payload).toEqual(payload);
  });

  it.each([
    ['a payload that breaks the schema', { ...event, payload: { batchId: 'b1' } as typeof payload }],
    ['an unknown type', { ...event, type: 'Nonsense' as typeof event.type }],
    ['a version that is not a positive integer', { ...event, aggregateVersion: 0 }],
    ['an empty correlation id', { ...event, correlationId: '' }],
  ])('rejects %s and writes nothing', async (_name, bad) => {
    const { db, committed } = fakeDb();
    await expect(db.transaction((tx) => writeEvent(tx, bad))).rejects.toThrow();
    expect(committed).toHaveLength(0);
  });

  it('turns an outbox row into an envelope the contract accepts', () => {
    const row: OutboxRow = {
      eventId: '6f1c1f7e-3f0a-4c6b-9a55-2d7b0b3f9d11',
      type: event.type,
      aggregateId: 'b1',
      aggregateVersion: 2,
      payload,
      correlationId: 'corr-1',
      occurredAt: new Date('2026-11-28T05:00:00.123Z'),
      publishedAt: null,
    };
    expect(Envelope.parse(toEnvelope(row, 'workflow'))).toMatchObject({
      producer: 'workflow',
      occurred_at: '2026-11-28T05:00:00.123Z',
    });
  });
});
