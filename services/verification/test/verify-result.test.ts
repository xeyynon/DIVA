import { describe, it, expect } from 'vitest';
import { buildVerifyResult, maskName } from '../src/domain/verify-result';
import type { CredentialCheck } from '../src/domain/credential';

describe('maskName', () => {
  it.each([
    ['Ravi Kumar', 'R*** K***'],
    ['  Ravi   Kumar  ', 'R*** K***'],
    ['Madonna', 'M***'],
    ['A B', 'A*** B***'],
    ['', ''],
    ['   ', ''],
    ['ரவி குமார்', 'ர*** க***'],
    ['रवि कुमार', 'र*** क***'],
    ['𝓡avi Kumar', '𝓡*** K***'], // astral code point stays whole
  ])('%j -> %j', (input, expected) => {
    expect(maskName(input)).toBe(expected);
  });

  it('does not leak the length of the name', () => {
    expect(maskName('Al')).toBe('A***');
    expect(maskName('Alexandrina')).toBe('A***');
  });
});

const now = new Date('2026-11-28T12:00:00.000Z');
const number = 'DIVA-2026-000123';
const good: CredentialCheck = {
  ok: true,
  claims: {
    certificateId: 'c1',
    certificateNumber: number,
    candidateId: 'ENR-TEST-001',
    holderName: 'Ravi Kumar',
    courseId: 'COURSE-TEST',
    courseName: 'Test Course',
    batchId: 'B1',
    ruleVersionId: 'RV1',
    issuedAt: '2026-11-28T10:00:00.000Z',
  },
};
const bad: CredentialCheck = { ok: false, reason: 'signature: failed' };

describe('buildVerifyResult', () => {
  it('unknown number -> NOT_FOUND', () => {
    expect(buildVerifyResult(number, null, null, now)).toEqual({
      result: { certificateNumber: number, status: 'NOT_FOUND', checkedAt: now.toISOString() },
    });
  });

  it('VALID with a good credential shows only the masked name, course and date', () => {
    const { result, problem } = buildVerifyResult(number, { certificateNumber: number, status: 'VALID' }, good, now);
    expect(problem).toBeUndefined();
    expect(result).toEqual({
      certificateNumber: number,
      status: 'VALID',
      holderNameMasked: 'R*** K***',
      courseName: 'Test Course',
      issuedAt: '2026-11-28T10:00:00.000Z',
      checkedAt: now.toISOString(),
    });
    expect(JSON.stringify(result)).not.toContain('Ravi');
    expect(JSON.stringify(result)).not.toContain('ENR-TEST-001');
  });

  it('VALID row with a bad credential is INVALID (never shown as genuine) and reports the problem', () => {
    const { result, problem } = buildVerifyResult(number, { certificateNumber: number, status: 'VALID' }, bad, now);
    expect(result.status).toBe('INVALID');
    expect(result.holderNameMasked).toBeUndefined();
    expect(problem).toBe('signature: failed');
  });

  it('VALID row without a stored credential is INVALID', () => {
    const { result, problem } = buildVerifyResult(number, { certificateNumber: number, status: 'VALID' }, null, now);
    expect(result.status).toBe('INVALID');
    expect(problem).toBeDefined();
  });

  it('CANCELLED stays CANCELLED, even with a good signature', () => {
    const { result } = buildVerifyResult(number, { certificateNumber: number, status: 'CANCELLED' }, good, now);
    expect(result.status).toBe('CANCELLED');
    expect(result.replacedBy).toBeUndefined();
  });

  it('CANCELLED with a bad signature is still CANCELLED (not VALID, not hidden)', () => {
    const { result, problem } = buildVerifyResult(number, { certificateNumber: number, status: 'CANCELLED' }, bad, now);
    expect(result.status).toBe('CANCELLED');
    expect(result.holderNameMasked).toBeUndefined();
    expect(problem).toBe('signature: failed');
  });

  it('REPLACED points to the new number', () => {
    const row = { certificateNumber: number, status: 'REPLACED' as const, replacedBy: 'DIVA-2026-000200' };
    const { result } = buildVerifyResult(number, row, good, now);
    expect(result).toMatchObject({ status: 'REPLACED', replacedBy: 'DIVA-2026-000200' });
  });
});
