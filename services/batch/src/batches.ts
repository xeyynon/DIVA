// Courses, rule versions and batches. Every state change and its event share one transaction.
import { randomUUID } from 'node:crypto';
import type { BatchView, Course, JwtClaims, RuleSet, RuleVersion } from '@diva/contracts';
import { HttpError, writeEvent, type Db, type Tx } from '@diva/platform';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { batches, candidates, courses, ruleVersions } from './db/schema';
import { parseSheet } from './domain/csv';
import { evaluate } from './domain/rules';

type BatchRow = typeof batches.$inferSelect;
type CandidateRow = typeof candidates.$inferSelect;
type RuleRow = typeof ruleVersions.$inferSelect;

const INSERT_CHUNK = 500; // Postgres allows 65535 parameters per statement

const toRuleVersion = (r: RuleRow): RuleVersion => ({
  ruleVersionId: r.ruleVersionId,
  version: r.version,
  minAttendancePct: r.minAttendancePct,
  minMarks: r.minMarks,
  createdAt: r.createdAt.toISOString(),
});

async function currentRules(tx: Db | Tx, courseId: string): Promise<RuleRow | undefined> {
  const [row] = await tx
    .select()
    .from(ruleVersions)
    .where(eq(ruleVersions.courseId, courseId))
    .orderBy(desc(ruleVersions.version))
    .limit(1);
  return row;
}

// ---------- courses and rules ----------

export async function listCourses(db: Db): Promise<Course[]> {
  const rows = await db
    .select()
    .from(courses)
    .innerJoin(ruleVersions, eq(ruleVersions.courseId, courses.courseId))
    .orderBy(asc(courses.courseId), desc(ruleVersions.version));
  const result = new Map<string, Course>();
  for (const row of rows) {
    const { courseId, name } = row.courses;
    if (!result.has(courseId)) {
      result.set(courseId, { courseId, name, currentRuleVersion: toRuleVersion(row.rule_versions) });
    }
  }
  return [...result.values()];
}

async function insertRuleVersion(
  tx: Tx,
  input: { courseId: string; version: number; rules: RuleSet; by: string; correlationId: string },
): Promise<RuleVersion> {
  const { courseId, version, rules, by, correlationId } = input;
  const [row] = await tx
    .insert(ruleVersions)
    .values({ ruleVersionId: randomUUID(), courseId, version, ...rules, createdBy: by })
    .returning();
  await writeEvent(tx, {
    type: 'RuleVersionPublished',
    aggregateId: courseId,
    aggregateVersion: version,
    correlationId,
    payload: { courseId, ruleVersionId: row!.ruleVersionId, version, rules, publishedBy: by },
  });
  return toRuleVersion(row!);
}

/** Adds a course with its rule version 1. Does nothing if the course already exists. */
export async function addCourse(
  db: Db,
  course: { courseId: string; name: string; rules: RuleSet },
  by: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const added = await tx
      .insert(courses)
      .values({ courseId: course.courseId, name: course.name })
      .onConflictDoNothing()
      .returning();
    if (added.length === 0) return false;
    await insertRuleVersion(tx, {
      courseId: course.courseId,
      version: 1,
      rules: course.rules,
      by,
      correlationId: randomUUID(),
    });
    return true;
  });
}

export async function publishRules(
  db: Db,
  input: { courseId: string; rules: RuleSet; by: string; correlationId: string },
): Promise<RuleVersion> {
  return db.transaction(async (tx) => {
    // The lock on the course row makes concurrent publishers take version numbers in turn.
    const [course] = await tx.select().from(courses).where(eq(courses.courseId, input.courseId)).for('update');
    if (!course) throw new HttpError(404, 'NOT_FOUND', 'No such course');
    const current = await currentRules(tx, input.courseId);
    return insertRuleVersion(tx, { ...input, version: (current?.version ?? 0) + 1 });
  });
}

// ---------- reading batches ----------

const toView = (batch: BatchRow, ruleVersion: number, rows: CandidateRow[]): BatchView => ({
  batchId: batch.batchId,
  centreId: batch.centreId,
  district: batch.district,
  courseId: batch.courseId,
  ruleVersion,
  status: batch.status,
  candidates: rows.map(({ candidateId, fullName, eligible, reasons }) => ({ candidateId, fullName, eligible, reasons })),
  ...(batch.lastReason === null ? {} : { lastReason: batch.lastReason }),
  updatedAt: batch.updatedAt.toISOString(),
  // 0 only while the batch is a draft: there is no submission to name yet.
  ...(batch.submissionVersion > 0 ? { submissionVersion: batch.submissionVersion } : {}),
});

/** Drafts belong to the centre alone. Officers see only what was submitted, district officers their own district. */
function canSee(user: JwtClaims, batch: BatchRow): boolean {
  if (user.role === 'CENTRE') return batch.centreId === user.centreId;
  if (batch.status === 'DRAFT') return false;
  if (user.role === 'DISTRICT_OFFICER') return batch.district === user.district;
  return user.role === 'STATE_OFFICER';
}

function visibleTo(user: JwtClaims) {
  if (user.role === 'CENTRE' && user.centreId) return eq(batches.centreId, user.centreId);
  if (user.role === 'DISTRICT_OFFICER' && user.district) {
    return and(eq(batches.district, user.district), ne(batches.status, 'DRAFT'));
  }
  if (user.role === 'STATE_OFFICER') return ne(batches.status, 'DRAFT');
  throw new HttpError(403, 'FORBIDDEN', 'Your account has no batches to see');
}

async function views(db: Db | Tx, where: ReturnType<typeof visibleTo>): Promise<BatchView[]> {
  const found = await db
    .select({ batch: batches, ruleVersion: ruleVersions.version })
    .from(batches)
    .innerJoin(ruleVersions, eq(ruleVersions.ruleVersionId, batches.ruleVersionId))
    .where(where)
    .orderBy(desc(batches.createdAt));
  if (found.length === 0) return [];
  const rows = await db
    .select()
    .from(candidates)
    .where(inArray(candidates.batchId, found.map((f) => f.batch.batchId)))
    .orderBy(asc(candidates.position));
  const byBatch = new Map<string, CandidateRow[]>(found.map((f) => [f.batch.batchId, []]));
  for (const row of rows) byBatch.get(row.batchId)!.push(row);
  return found.map((f) => toView(f.batch, f.ruleVersion, byBatch.get(f.batch.batchId)!));
}

export const listBatches = async (db: Db, user: JwtClaims) => views(db, visibleTo(user));

export async function getBatch(db: Db, batchId: string, user: JwtClaims): Promise<BatchView> {
  // One snapshot, so the status, rule version and candidate decisions belong together.
  return db.transaction(
    async (tx) => {
      const [batch] = await tx.select().from(batches).where(eq(batches.batchId, batchId));
      if (!batch) throw new HttpError(404, 'NOT_FOUND', 'No such batch');
      if (!canSee(user, batch)) throw new HttpError(403, 'FORBIDDEN', 'This batch is not yours to see');
      return (await views(tx, eq(batches.batchId, batchId)))[0]!;
    },
    { isolationLevel: 'repeatable read' },
  );
}

// ---------- upload and submit ----------

/** Validates, evaluates under the course's newest rules and saves a DRAFT. One bad row saves nothing. */
export async function createBatch(
  db: Db,
  input: { user: JwtClaims; courseId: string; file: Uint8Array },
): Promise<BatchView> {
  const { user, courseId } = input;
  if (!user.centreId || !user.district) {
    throw new HttpError(403, 'FORBIDDEN', 'Your account is not linked to a training centre');
  }
  const { centreId, district } = user;
  const sheet = parseSheet(input.file);
  if (!sheet.ok) {
    throw new HttpError(422, 'VALIDATION_FAILED', 'The sheet has errors; nothing was saved', sheet.errors);
  }

  return db.transaction(async (tx) => {
    const rules = await currentRules(tx, courseId);
    if (!rules) throw new HttpError(404, 'NOT_FOUND', 'No such course');
    const batchId = randomUUID();
    await tx.insert(batches).values({
      batchId,
      centreId,
      district,
      courseId,
      ruleVersionId: rules.ruleVersionId,
      status: 'DRAFT',
      createdBy: user.sub,
    });
    const rows = sheet.rows.map((row, position) => ({ batchId, position, ...row, ...evaluate(rules, row) }));
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      await tx.insert(candidates).values(rows.slice(i, i + INSERT_CHUNK));
    }
    return (await views(tx, eq(batches.batchId, batchId)))[0]!;
  });
}

/**
 * DRAFT -> SUBMITTED keeps the decisions made at upload. A RETURNED batch is decided again under the
 * current rules before it goes back.
 */
export async function submitBatch(
  db: Db,
  input: { batchId: string; user: JwtClaims; correlationId: string },
): Promise<BatchView> {
  const { batchId, user, correlationId } = input;
  return db.transaction(async (tx) => {
    const [batch] = await tx.select().from(batches).where(eq(batches.batchId, batchId)).for('update');
    if (!batch) throw new HttpError(404, 'NOT_FOUND', 'No such batch');
    if (batch.centreId !== user.centreId) throw new HttpError(403, 'FORBIDDEN', 'This batch belongs to another centre');
    if (batch.status !== 'DRAFT' && batch.status !== 'RETURNED') {
      throw new HttpError(409, 'CONFLICT', `A batch with status ${batch.status} cannot be submitted`);
    }

    const rules =
      batch.status === 'RETURNED'
        ? await currentRules(tx, batch.courseId)
        : (await tx.select().from(ruleVersions).where(eq(ruleVersions.ruleVersionId, batch.ruleVersionId)))[0];
    const [course] = await tx.select().from(courses).where(eq(courses.courseId, batch.courseId));
    const rows = await tx
      .select()
      .from(candidates)
      .where(eq(candidates.batchId, batchId))
      .orderBy(asc(candidates.position));
    const decided = rows.map((row) => ({ ...row, ...evaluate(rules!, row) }));

    if (batch.status === 'RETURNED') {
      for (const row of decided) {
        await tx
          .update(candidates)
          .set({ eligible: row.eligible, reasons: row.reasons })
          .where(and(eq(candidates.batchId, batchId), eq(candidates.candidateId, row.candidateId)));
      }
    }

    const submissionVersion = batch.submissionVersion + 1;
    await tx
      .update(batches)
      .set({ status: 'SUBMITTED', submissionVersion, ruleVersionId: rules!.ruleVersionId, updatedAt: sql`now()` })
      .where(eq(batches.batchId, batchId));

    await writeEvent(tx, {
      type: 'BatchSubmitted',
      aggregateId: batchId,
      aggregateVersion: submissionVersion,
      correlationId,
      payload: {
        batchId,
        centreId: batch.centreId,
        district: batch.district,
        courseId: batch.courseId,
        courseName: course!.name,
        ruleVersionId: rules!.ruleVersionId,
        ruleVersion: rules!.version,
        candidates: (batch.status === 'RETURNED' ? decided : rows).map((c) => ({
          candidateId: c.candidateId,
          fullName: c.fullName,
          phone: c.phone,
          attendancePct: c.attendancePct,
          marks: c.marks,
          eligible: c.eligible,
          reasons: c.reasons,
        })),
        submittedBy: user.sub,
      },
    });
    return (await views(tx, eq(batches.batchId, batchId)))[0]!;
  });
}
