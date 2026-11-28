import type { RowError } from '@diva/contracts';
import { CsvError, parse } from 'csv-parse/sync';
import { z } from 'zod';

export const CSV_COLUMNS = ['candidate_id', 'full_name', 'phone', 'attendance_pct', 'marks'] as const;

export type SheetRow = {
  candidateId: string;
  fullName: string;
  phone: string;
  attendancePct: number;
  marks: number;
};

/** Either every row is good, or nothing is returned: the caller can't save part of a sheet. */
export type ParsedSheet = { ok: true; rows: SheetRow[] } | { ok: false; errors: RowError[] };

const text = (max: number) =>
  z
    .string()
    .min(1, 'is required')
    .max(max, `must be at most ${max} characters`)
    .regex(/^\P{Cc}*$/u, 'must not contain line breaks, tabs or other control characters');

// At most 2 decimals: a longer value such as 74.99999999999999999 would round up to the minimum.
const DECIMAL = /^\d{1,6}(\.\d{1,2})?$/;
const decimal = (message: string) => z.string().regex(DECIMAL, message).transform(Number);

const ATTENDANCE_MESSAGE = 'must be a number from 0 to 100 with at most 2 decimals, without a % sign';

const Row = z.object({
  candidate_id: text(64),
  full_name: text(120),
  phone: z.string().regex(/^\+[1-9]\d{7,14}$/, 'must be in international format: + then 8 to 15 digits, no spaces'),
  attendance_pct: decimal(ATTENDANCE_MESSAGE).pipe(z.number().max(100, ATTENDANCE_MESSAGE)),
  marks: decimal('must be a number of 0 or more with at most 2 decimals'),
});

const fail = (row: number, field: string, message: string): ParsedSheet => ({
  ok: false,
  errors: [{ row, field, message }],
});

/** Row numbers in errors are 1-based sheet rows; the header is row 1. */
export function parseSheet(file: Uint8Array): ParsedSheet {
  let content: string;
  try {
    // fatal: a file in another encoding would otherwise put garbled names on certificates. Strips a BOM.
    content = new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    return fail(1, 'file', 'the file is not UTF-8 text; save it as "CSV UTF-8"');
  }

  let records: string[][];
  try {
    records = parse(content, {
      // Column counts are checked below, row by row, so one short row doesn't hide the other errors.
      relax_column_count: true,
      record_delimiter: ['\r\n', '\n', '\r'],
    });
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    // Broken quoting: the rest of the file can't be read reliably, so only this row is reported.
    const readBefore = typeof error.records === 'number' ? error.records : 0;
    return fail(readBefore + 1, 'file', 'broken quoting: a " is unmatched or in the wrong place');
  }

  const [header, ...body] = records;
  if (!header) return fail(1, 'header', 'the file is empty');
  if (header.length !== CSV_COLUMNS.length || CSV_COLUMNS.some((name, i) => header[i] !== name)) {
    return fail(1, 'header', `the header row must be exactly ${CSV_COLUMNS.join(',')}`);
  }

  const rows: SheetRow[] = [];
  const errors: RowError[] = [];
  const firstRowOf = new Map<string, number>();
  let dataRows = 0;

  body.forEach((record, index) => {
    const row = index + 2;
    const values = record.map((value) => value.trim());
    // Spreadsheets often export blank lines or ",,,,". They still count towards the row number.
    if (values.every((value) => value === '')) return;
    dataRows += 1;

    if (values.length !== CSV_COLUMNS.length) {
      errors.push({ row, field: 'row', message: `expected ${CSV_COLUMNS.length} columns, found ${values.length}` });
      return;
    }

    const cells = Object.fromEntries(CSV_COLUMNS.map((name, i) => [name, values[i]]));
    const result = Row.safeParse(cells);
    if (!result.success) {
      // One error per cell is enough to fix it.
      const seen = new Set<string>();
      for (const issue of result.error.issues) {
        const field = String(issue.path[0]);
        if (seen.has(field)) continue;
        seen.add(field);
        errors.push({ row, field, message: issue.message });
      }
    }

    // Checked even when other cells of the row are wrong.
    const candidateId = values[0] ?? '';
    const firstRow = firstRowOf.get(candidateId);
    if (firstRow !== undefined) {
      errors.push({ row, field: 'candidate_id', message: `duplicate of row ${firstRow}` });
    } else if (candidateId !== '') {
      firstRowOf.set(candidateId, row);
    }

    if (result.success) {
      rows.push({
        candidateId: result.data.candidate_id,
        fullName: result.data.full_name,
        phone: result.data.phone,
        attendancePct: result.data.attendance_pct,
        marks: result.data.marks,
      });
    }
  });

  if (dataRows === 0) return fail(2, 'file', 'the sheet has no candidate rows');
  return errors.length > 0 ? { ok: false, errors } : { ok: true, rows };
}
