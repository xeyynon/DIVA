import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/domain/rules';

const v2 = { version: 2, minAttendancePct: 75, minMarks: 40 };

describe('evaluate', () => {
  it('is eligible with no reasons above both minimums', () => {
    expect(evaluate(v2, { attendancePct: 88.5, marks: 61 })).toEqual({ eligible: true, reasons: [] });
  });

  it('counts a value exactly on the minimum as eligible', () => {
    expect(evaluate(v2, { attendancePct: 75, marks: 40 })).toEqual({ eligible: true, reasons: [] });
  });

  it('names the rule version in the attendance reason', () => {
    expect(evaluate(v2, { attendancePct: 62, marks: 40 })).toEqual({
      eligible: false,
      reasons: ['attendance 62% < 75% (rule v2)'],
    });
  });

  it('gives one reason per failed rule, keeping decimals as written', () => {
    expect(evaluate(v2, { attendancePct: 74.99, marks: 39.5 })).toEqual({
      eligible: false,
      reasons: ['attendance 74.99% < 75% (rule v2)', 'marks 39.5 < 40 (rule v2)'],
    });
  });

  // Rules half only. That stored decisions keep their rule version is still to be tested against the database.
  it('scenario-2 (rules): each decision follows, and names, the rule version it was evaluated under', () => {
    const row = { attendancePct: 76, marks: 42 };
    expect(evaluate({ version: 1, minAttendancePct: 75, minMarks: 40 }, row).eligible).toBe(true);
    expect(evaluate({ version: 2, minAttendancePct: 75, minMarks: 45 }, row)).toEqual({
      eligible: false,
      reasons: ['marks 42 < 45 (rule v2)'],
    });
  });
});
