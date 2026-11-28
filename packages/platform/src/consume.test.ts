import { describe, expect, it, vi } from 'vitest';
import { processMessage } from './consume';
import { correlation } from './log';
import { fakeDb } from './testing/fake-db';

const envelope = {
  event_id: '6f1c1f7e-3f0a-4c6b-9a55-2d7b0b3f9d11',
  type: 'BatchDistrictApproved',
  aggregate_id: 'b1',
  aggregate_version: 2,
  occurred_at: '2026-11-28T05:00:00.000Z',
  correlation_id: 'corr-7',
  producer: 'workflow',
  payload: { batchId: 'b1', approverIds: ['officer-a', 'officer-b'] },
};
const raw = JSON.stringify(envelope);

describe('processMessage', () => {
  it('runs the handler once when the same event arrives twice', async () => {
    const { db } = fakeDb();
    const handler = vi.fn(async () => {});
    const handlers = { BatchDistrictApproved: handler };
    expect(await processMessage(db, 'batch', handlers, raw)).toEqual({ kind: 'handled' });
    expect(await processMessage(db, 'batch', handlers, raw)).toEqual({ kind: 'duplicate' });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('keeps no inbox row when the handler throws, so the retry runs it again', async () => {
    const { db, committed } = fakeDb();
    const handler = vi.fn(async () => {});
    handler.mockRejectedValueOnce(new Error('prerequisite missing'));
    const handlers = { BatchDistrictApproved: handler };
    await expect(processMessage(db, 'batch', handlers, raw)).rejects.toThrow('prerequisite missing');
    expect(committed).toHaveLength(0);
    expect(await processMessage(db, 'batch', handlers, raw)).toEqual({ kind: 'handled' });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('runs the handler under the event correlation id', async () => {
    const { db } = fakeDb();
    let seen: string | undefined;
    await processMessage(db, 'batch', {
      BatchDistrictApproved: async () => {
        seen = correlation.getStore()?.correlationId;
      },
    }, raw);
    expect(seen).toBe('corr-7');
  });

  it('ignores a type this service has no handler for', async () => {
    const { db, committed } = fakeDb();
    expect(await processMessage(db, 'batch', {}, raw)).toEqual({ kind: 'ignored' });
    expect(committed).toHaveLength(0);
  });

  it.each([
    ['text that is not JSON', 'nope'],
    ['an envelope without an event id', JSON.stringify({ ...envelope, event_id: undefined })],
    ['a payload that breaks the schema', JSON.stringify({ ...envelope, payload: { batchId: 1 } })],
  ])('reports %s as invalid without calling the handler', async (_name, bad) => {
    const { db } = fakeDb();
    const handler = vi.fn(async () => {});
    const outcome = await processMessage(db, 'batch', { BatchDistrictApproved: handler }, bad);
    expect(outcome.kind).toBe('invalid');
    expect(handler).not.toHaveBeenCalled();
  });
});
