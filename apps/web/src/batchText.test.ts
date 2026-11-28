import type { AuditEntry } from '@diva/contracts';
import { describe, expect, it } from 'vitest';
import { approvedThisSubmission, deliveryText } from './batchText';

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

describe('delivery wording', () => {
  it.each([
    ['CANCELLED', 'PENDING', 'Not sent (cancelled)'],
    ['VALID', 'PENDING', 'Not sent yet'],
    ['CANCELLED', 'DELIVERED_SMS', 'Sent by SMS'],
    ['CANCELLED', 'FAILED', 'Delivery failed'],
  ] as const)('BW-B6: %s with delivery %s reads "%s"', (status, delivery, words) => {
    expect(deliveryText({ status, delivery })).toBe(words);
  });

  it('RV-B3: a replaced certificate that was never sent says it was replaced, not cancelled', () => {
    expect(deliveryText({ status: 'REPLACED', delivery: 'PENDING' })).toBe('Not sent (replaced)');
  });
});
