import { describe, expect, it } from 'vitest';
import { parseSheet } from '../src/domain/csv';

const HEADER = 'candidate_id,full_name,phone,attendance_pct,marks';
const GOOD = 'TEST-001,Sample Person One,+919800000001,82.5,67';

const sheet = (...lines: string[]) => parseSheet(Buffer.from(lines.join('\n'), 'utf8'));
const errorsOf = (...lines: string[]) => {
  const result = sheet(...lines);
  if (result.ok) throw new Error('expected the sheet to be refused');
  return result.errors;
};
/** [row, field] pairs, for tests that don't care about the wording. */
const where = (...lines: string[]) => errorsOf(...lines).map((e) => [e.row, e.field]);

describe('parseSheet: good sheets', () => {
  it('returns typed rows', () => {
    expect(sheet(HEADER, GOOD)).toEqual({
      ok: true,
      rows: [
        { candidateId: 'TEST-001', fullName: 'Sample Person One', phone: '+919800000001', attendancePct: 82.5, marks: 67 },
      ],
    });
  });

  it('accepts a BOM, CRLF line ends, quoted commas, padding and trailing blank rows', () => {
    const text = `﻿${HEADER}\r\nTEST-001,"Person, Sample", +919800000001 ,100,0\r\n,,,,\r\n\r\n`;
    expect(parseSheet(Buffer.from(text, 'utf8'))).toEqual({
      ok: true,
      rows: [{ candidateId: 'TEST-001', fullName: 'Person, Sample', phone: '+919800000001', attendancePct: 100, marks: 0 }],
    });
  });

  it('accepts mixed line endings', () => {
    const text = `${HEADER}\r\n${GOOD}\nTEST-002,Sample Person Two,+919800000002,70,30\r\n`;
    const result = parseSheet(Buffer.from(text, 'utf8'));
    expect(result.ok && result.rows.map((r) => r.marks)).toEqual([67, 30]);
  });

  it('keeps non-Latin names intact', () => {
    const result = sheet(HEADER, 'TEST-001,சோதனை நபர்,+919800000001,80,50');
    expect(result.ok && result.rows[0]?.fullName).toBe('சோதனை நபர்');
  });
});

describe('parseSheet: refused files', () => {
  it('refuses an empty file', () => {
    expect(where('')).toEqual([[1, 'header']]);
  });

  it('refuses a sheet with a header and no candidates', () => {
    expect(where(HEADER, ',,,,', '')).toEqual([[2, 'file']]);
  });

  it.each([
    ['reordered', 'full_name,candidate_id,phone,attendance_pct,marks'],
    ['renamed', 'candidate_id,name,phone,attendance_pct,marks'],
    ['capitalised', 'Candidate_ID,full_name,phone,attendance_pct,marks'],
    ['extra column', `${HEADER},notes`],
    ['missing column', 'candidate_id,full_name,phone,attendance_pct'],
    ['semicolons', HEADER.replaceAll(',', ';')],
  ])('refuses a %s header', (_name, header) => {
    expect(where(header, GOOD)).toEqual([[1, 'header']]);
  });

  it('refuses a file that is not UTF-8', () => {
    const latin1 = Buffer.from(`${HEADER}\nTEST-001,Ren\xe9 Sample,+919800000001,80,50`, 'latin1');
    expect(parseSheet(latin1)).toMatchObject({ ok: false, errors: [{ row: 1, field: 'file' }] });
  });

  it('reports the row where a quote is left open', () => {
    expect(where(HEADER, GOOD, 'TEST-002,"Sample,+919800000002,80,50')).toEqual([[3, 'file']]);
  });

  it('reports the row with a stray quote', () => {
    expect(where(HEADER, GOOD, 'TEST-002,Sam"ple,+919800000002,80,50', GOOD)).toEqual([[3, 'file']]);
  });
});

describe('parseSheet: row errors', () => {
  it('reports every bad row with its sheet row number, and returns no rows', () => {
    const result = sheet(
      HEADER,
      GOOD,
      'TEST-002,,+919800000002,80,50',
      'TEST-003,Sample Person Three,9800000003,101,-4',
      'TEST-004,Sample Person Four,+919800000004,80,50',
      'TEST-005,Sample Person Five,+919800000005,eighty,',
    );
    expect(result).not.toHaveProperty('rows');
    expect(result.ok ? [] : result.errors.map((e) => [e.row, e.field])).toEqual([
      [3, 'full_name'],
      [4, 'phone'],
      [4, 'attendance_pct'],
      [4, 'marks'],
      [6, 'attendance_pct'],
      [6, 'marks'],
    ]);
  });

  it('keeps sheet row numbers when blank rows are in between', () => {
    expect(where(HEADER, GOOD, '', ',,,,', 'TEST-002,,+919800000002,80,50')).toEqual([[5, 'full_name']]);
  });

  it('reports short and long rows without hiding later errors', () => {
    expect(errorsOf(HEADER, 'TEST-001,Sample', `${GOOD},extra`, 'TEST-003,Sample,bad,80,50')).toEqual([
      { row: 2, field: 'row', message: 'expected 5 columns, found 2' },
      { row: 3, field: 'row', message: 'expected 5 columns, found 6' },
      { row: 4, field: 'phone', message: expect.any(String) },
    ]);
  });

  it('reports a duplicate candidate_id on the later row, even if that row has other errors', () => {
    expect(errorsOf(HEADER, GOOD, 'TEST-001,Other Person,bad,80,50')).toEqual([
      { row: 3, field: 'phone', message: expect.any(String) },
      { row: 3, field: 'candidate_id', message: 'duplicate of row 2' },
    ]);
  });

  it('treats ids that differ only by surrounding spaces as duplicates', () => {
    expect(where(HEADER, GOOD, ' TEST-001 ,Sample Person Two,+919800000002,80,50')).toEqual([[3, 'candidate_id']]);
  });

  it.each(['62%', '1e2', '0x4B', '100.5', '74.999999999999999999', '-1', 'NaN', 'Infinity', ''])(
    'refuses attendance "%s"',
    (value) => {
      expect(where(HEADER, `TEST-001,Sample,+919800000001,${value},50`)).toEqual([[2, 'attendance_pct']]);
    },
  );

  it.each(['+91 98000 00001', '919800000001', '+0919800000001', '9.198E+11', ''])('refuses phone "%s"', (value) => {
    expect(where(HEADER, `TEST-001,Sample,${value},80,50`)).toEqual([[2, 'phone']]);
  });

  it('refuses a name with a line break inside quotes', () => {
    expect(where(HEADER, 'TEST-001,"Sample\nPerson",+919800000001,80,50')).toEqual([[2, 'full_name']]);
  });

  it('gives one error per cell', () => {
    expect(errorsOf(HEADER, ',Sample,+919800000001,80,50')).toEqual([
      { row: 2, field: 'candidate_id', message: 'is required' },
    ]);
  });
});
