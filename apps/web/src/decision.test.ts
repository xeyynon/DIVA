import type { WorkflowView } from '@diva/contracts';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type Api } from './api/client';
import { sendDecision } from './decision';

const view: WorkflowView = { batchId: 'b1', status: 'SUBMITTED', votes: [] };
const answering = (answer: () => Promise<WorkflowView>) => ({ decide: vi.fn<Api['decide']>(answer) });
const refusing = (status: number, message: string) => answering(() => Promise.reject(new ApiError(status, 'CONFLICT', message)));

describe('sending a decision', () => {
  it('sends an approval without a reason and a return with one', async () => {
    const api = answering(async () => view);
    await sendDecision(api, 'b1', 'approve', 'ignored');
    await sendDecision(api, 'b1', 'return', 'check row 4');
    expect(api.decide.mock.calls.map((call) => call[1])).toEqual([{ action: 'approve' }, { action: 'return', reason: 'check row 4' }]);
  });

  it('IV-B3: the decision carries the submission the officer was shown', async () => {
    const api = answering(async () => view);
    await sendDecision(api, 'b1', 'approve', '', 3);
    await sendDecision(api, 'b1', 'reject', 'wrong course', 3);
    expect(api.decide.mock.calls.map((call) => call[1])).toEqual([
      { action: 'approve', submissionVersion: 3 },
      { action: 'reject', reason: 'wrong course', submissionVersion: 3 },
    ]);
  });

  it('IV-B3: sends no version when the batch service gave none', async () => {
    const api = answering(async () => view);
    await sendDecision(api, 'b1', 'approve', '', undefined);
    expect(api.decide.mock.calls[0]![1]).toStrictEqual({ action: 'approve' });
  });

  it.each(['you already voted on this submission','this batch was already decided at this stage (status REJECTED)'])(
    'FE-B1: a 409 says the batch moved on and gives the reason (%s)',
    async (reason) => {
      await expect(sendDecision(refusing(409, reason), 'b1', 'approve', '')).resolves.toEqual({
        conflict: `This batch has already moved on: ${reason}`,
      });
    },
  );

  it('passes other failures on', async () => {
    await expect(sendDecision(refusing(503, 'down'), 'b1', 'approve', '')).rejects.toMatchObject({ status: 503 });
  });
});
