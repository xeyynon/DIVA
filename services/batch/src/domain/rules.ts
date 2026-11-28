import type { RuleSet } from '@diva/contracts';

/** A rule set together with its version number, so every reason can name the rule that produced it. */
export type VersionedRules = RuleSet & { version: number };

export type Evaluation = { eligible: boolean; reasons: string[] };

/** Both minimums are inclusive: a candidate exactly on the minimum is eligible. */
export function evaluate(rules: VersionedRules, row: { attendancePct: number; marks: number }): Evaluation {
  const rule = `(rule v${rules.version})`;
  const reasons: string[] = [];
  if (row.attendancePct < rules.minAttendancePct) {
    reasons.push(`attendance ${row.attendancePct}% < ${rules.minAttendancePct}% ${rule}`);
  }
  if (row.marks < rules.minMarks) {
    reasons.push(`marks ${row.marks} < ${rules.minMarks} ${rule}`);
  }
  return { eligible: reasons.length === 0, reasons };
}
