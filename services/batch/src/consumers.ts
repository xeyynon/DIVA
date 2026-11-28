// Workflow decisions -> batch status, so the centre sees where its batch is and why it came back.
import type { BatchStatus } from '@diva/contracts';
import type { EventHandlers, Tx } from '@diva/platform';
import { and, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { batches } from './db/schema';

async function apply(
  tx: Tx,
  event: { aggregate_version: number; payload: { batchId: string } },
  status: BatchStatus,
  reason?: string,
): Promise<void> {
  const { batchId } = event.payload;
  // Not an id this service ever issued: there is nothing to update, and retrying would never help.
  if (!z.uuid().safeParse(batchId).success) return;
  // Only a newer workflow event may change the row: a late or repeated one updates nothing.
  await tx
    .update(batches)
    .set({
      status,
      workflowVersion: event.aggregate_version,
      updatedAt: sql`now()`,
      ...(reason === undefined ? {} : { lastReason: reason }),
    })
    .where(and(eq(batches.batchId, batchId), lt(batches.workflowVersion, event.aggregate_version)));
}

export const workflowHandlers: EventHandlers = {
  BatchReturned: (tx, event) => apply(tx, event, 'RETURNED', event.payload.reason),
  BatchRejected: (tx, event) => apply(tx, event, 'REJECTED', event.payload.reason),
  BatchDistrictApproved: (tx, event) => apply(tx, event, 'DISTRICT_APPROVED'),
  BatchApproved: (tx, event) => apply(tx, event, 'STATE_APPROVED'),
};
