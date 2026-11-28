import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSheet } from '../src/domain/csv';
import { evaluate } from '../src/domain/rules';

const load = (name: string) => parseSheet(readFileSync(new URL(`../seed/${name}`, import.meta.url)));

describe('sample sheets in seed/', () => {
  it('batch-75-valid.csv holds 75 candidates, 7 of them ineligible at 75% attendance and 40 marks', () => {
    const result = load('batch-75-valid.csv');
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(result.rows).toHaveLength(75);
    expect(new Set(result.rows.map((r) => r.phone)).size).toBe(75);

    const ineligible = (minMarks: number) =>
      result.rows.filter((row) => !evaluate({ version: 1, minAttendancePct: 75, minMarks }, row).eligible).length;
    expect(ineligible(40)).toBe(7);
    // A pass mark raised to 45 changes decisions: ENR-0033 (40), ENR-0058 (41.5) and ENR-0064 (43) drop out.
    expect(ineligible(45)).toBe(10);
  });

  // Parsing half only. "Saves nothing" in the database is still to be tested on POST /batches.
  it('scenario-1 (parsing): a sheet with 3 bad rows returns 3 RowErrors and no rows to save', () => {
    const result = load('batch-invalid-rows.csv');
    expect(result).not.toHaveProperty('rows');
    expect(result).toEqual({
      ok: false,
      errors: [
        { row: 3, field: 'full_name', message: 'is required' },
        { row: 5, field: 'attendance_pct', message: expect.stringContaining('from 0 to 100') },
        { row: 7, field: 'candidate_id', message: 'duplicate of row 2' },
      ],
    });
  });
});
