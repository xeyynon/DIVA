// Approval state machine: SUBMITTED -> DISTRICT_APPROVED -> STATE_APPROVED, or RETURNED / REJECTED.
// Pure: the caller holds the row lock, passes the current state in and persists the result.
import { LIMITS, type BatchStatus, type DecisionBody, type EventType, type JwtClaims, type Role, type Stage } from '@diva/contracts';
import type { z } from 'zod';

export type StageName = z.infer<typeof Stage>;

export type Actor = Pick<JwtClaims, 'sub' | 'role' | 'district'>;

export type BatchState = {
  status: BatchStatus;
  district: string;
  /** Officers who already voted on THIS submission version at the stage that is currently open. */
  voterIds: string[];
};

export type Decision =
  | {
      ok: true;
      stage: StageName;
      status: BatchStatus;
      /** Distinct approvers of this stage, including this vote. Empty for return and reject. */
      approverIds: string[];
      /** Event to write, only on the vote that changes the status; null otherwise. */
      emit: Extract<EventType, 'BatchDistrictApproved' | 'BatchApproved' | 'BatchReturned' | 'BatchRejected'> | null;
      reason?: string;
    }
  | { ok: false; code: 'FORBIDDEN' | 'CONFLICT' | 'VALIDATION_FAILED'; message: string };

// QUALITY_REVIEWER has no stage until the optional quality review is built.
const STAGE_OF_ROLE: Partial<Record<Role, StageName>> = {
  DISTRICT_OFFICER: 'DISTRICT',
  STATE_OFFICER: 'STATE',
};

const OPEN_STAGE: Partial<Record<BatchStatus, StageName>> = {
  SUBMITTED: 'DISTRICT',
  DISTRICT_APPROVED: 'STATE',
};

/** The stage waiting for votes, or undefined when the batch takes none. */
export const openStage = (status: BatchStatus): StageName | undefined => OPEN_STAGE[status];

const deny = (code: 'FORBIDDEN' | 'CONFLICT' | 'VALIDATION_FAILED', message: string): Decision => ({
  ok: false,
  code,
  message,
});

export function decide(batch: BatchState, actor: Actor, body: z.infer<typeof DecisionBody>): Decision {
  const stage = STAGE_OF_ROLE[actor.role];
  if (!stage) return deny('FORBIDDEN', 'your role does not decide on batches');
  // Checked before the status, so an officer of another district learns nothing about the batch.
  if (stage === 'DISTRICT' && actor.district !== batch.district) {
    return deny('FORBIDDEN', 'this batch belongs to another district');
  }

  const open = openStage(batch.status);
  if (open !== stage) {
    // The state office is early while the district stage is open. Everything else is too late.
    return stage === 'STATE' && open === 'DISTRICT'
      ? deny('FORBIDDEN', 'the district has not approved this batch yet')
      : deny('CONFLICT', `this batch was already decided at this stage (status ${batch.status})`);
  }
  if (batch.voterIds.includes(actor.sub)) return deny('CONFLICT', 'you already voted on this submission');

  if (body.action !== 'approve') {
    const reason = body.reason?.trim() ?? '';
    if (reason.length < 3) return deny('VALIDATION_FAILED', `a reason is required to ${body.action} a batch`);
    const returned = body.action === 'return';
    return {
      ok: true,
      stage,
      status: returned ? 'RETURNED' : 'REJECTED',
      approverIds: [],
      emit: returned ? 'BatchReturned' : 'BatchRejected',
      reason,
    };
  }

  const approverIds = [...new Set([...batch.voterIds, actor.sub])];
  const needed = stage === 'DISTRICT' ? LIMITS.districtQuorum : 1;
  if (approverIds.length < needed) return { ok: true, stage, status: batch.status, approverIds, emit: null };

  return stage === 'DISTRICT'
    ? { ok: true, stage, status: 'DISTRICT_APPROVED', approverIds, emit: 'BatchDistrictApproved' }
    : { ok: true, stage, status: 'STATE_APPROVED', approverIds, emit: 'BatchApproved' };
}
