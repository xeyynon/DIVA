// Sending an officer's decision. Kept apart from the panel so it can be tested without a browser.
import type { WorkflowView } from '@diva/contracts';
import { ApiError, type Api, type Decision } from './api/client';

export type DecisionResult = { view: WorkflowView } | { conflict: string };

export async function sendDecision(
  api: Pick<Api, 'decide'>,
  batchId: string,
  action: Decision['action'],
  reason: string,
  /** The submission on the officer's screen; the service refuses the decision if a newer one exists. */
  submissionVersion?: number,
): Promise<DecisionResult> {
  const body: Decision = {
    action,
    ...(action === 'approve' ? {} : { reason }),
    ...(submissionVersion === undefined ? {} : { submissionVersion }),
  };
  try {
    return { view: await api.decide(batchId, body) };
  } catch (cause) {
    // A 409 has several causes (this officer voted, the stage closed, a newer submission): the server says which.
    if (cause instanceof ApiError && cause.status === 409) return { conflict: `This batch has already moved on: ${cause.message}` };
    throw cause;
  }
}
