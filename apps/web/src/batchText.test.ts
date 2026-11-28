import type { AuditEntry } from '@diva/contracts';
import { describe, expect, it } from 'vitest';
import { approvalSteps, approvedThisSubmission } from './batchText';

describe('approval path', () => {
  it.each([
    ['DRAFT', ['draft', 'todo', 'todo']],
    ['SUBMITTED', ['done', 'progress', 'todo']],
    ['DISTRICT_APPROVED', ['done', 'done', 'progress']],
    ['STATE_APPROVED', ['done', 'done', 'done']],
    ['RETURNED', ['warn', 'todo', 'todo']],
    ['REJECTED', []],
  ] as const)('%s', (status, marks) => {
    expect(approvalSteps(status).map((step) => step.mark)).toEqual(marks);
  });

  it('shows a vote count only when it is known', () => {
    expect(approvalSteps('SUBMITTED', 1)[1]!.detail).toBe('1 of 2 approved');
    expect(approvalSteps('SUBMITTED')[1]!.detail).toBe('Reviewing');
  });
});

const entry = (action: string, actorId = 'me', stage = 'DISTRICT'): AuditEntry => ({ at: '2026-11-28T05:00:00.000Z', action, actorId, stage });

describe('has this officer already approved the open submission', () => {
  it.each([
    ['no history', [], false],
    ['my approval', [entry('approve')], true],
    ["another officer's approval", [entry('approve', 'other')], false],
    ['my approval at another stage', [entry('approve', 'me', 'STATE')], false],
    ['my approval before a return', [entry('approve'), entry('return', 'other')], false],
    ['my approval after a return', [entry('return', 'other'), entry('approve')], true],
  ])('%s: %s', (_name, history, expected) => {
    expect(approvedThisSubmission(history, 'me', 'DISTRICT')).toBe(expected);
  });
});
