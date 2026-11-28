import { RuleSet } from '@diva/contracts';
import { createApp, HttpError, requireAuth, type Db } from '@diva/platform';
import type { Express, Request, RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { createBatch, getBatch, listBatches, listCourses, publishRules, submitBatch } from './batches';

const MAX_FILE_BYTES = 1024 * 1024;

const fileError = (message: string) =>
  new HttpError(422, 'VALIDATION_FAILED', 'The sheet has errors; nothing was saved', [
    { row: 1, field: 'file', message },
  ]);

const multipart = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 5 },
}).single('file');

const readUpload: RequestHandler = (req, res, next) => {
  multipart(req, res, (err: unknown) => {
    if (!err) return next();
    const tooLarge = (err as { code?: string }).code === 'LIMIT_FILE_SIZE';
    next(fileError(tooLarge ? 'the file is larger than 1 MB' : 'send one CSV file in the field "file"'));
  });
};

/** An id that isn't a UUID can't exist; answer 404 instead of asking the database. */
function batchIdOf(req: Request): string {
  const parsed = z.uuid().safeParse(req.params.batchId);
  if (!parsed.success) throw new HttpError(404, 'NOT_FOUND', 'No such batch');
  return parsed.data;
}

export function createBatchApp(db: Db): Express {
  const app = createApp('batch');

  app.get('/courses', requireAuth(), async (_req, res) => {
    res.json(await listCourses(db));
  });

  app.post('/courses/:courseId/rules', requireAuth('STATE_OFFICER'), async (req, res) => {
    const rules = RuleSet.parse(req.body);
    const published = await publishRules(db, {
      courseId: String(req.params.courseId),
      rules,
      by: req.user!.sub,
      correlationId: req.correlationId,
    });
    res.status(201).json(published);
  });

  app.post('/batches', requireAuth('CENTRE'), readUpload, async (req, res) => {
    if (!req.file) throw fileError('send one CSV file in the field "file"');
    const courseId = z.string().min(1).safeParse(req.body?.courseId);
    if (!courseId.success) {
      throw new HttpError(422, 'VALIDATION_FAILED', 'Choose a course', [
        { row: 1, field: 'courseId', message: 'is required' },
      ]);
    }
    res.status(201).json(await createBatch(db, { user: req.user!, courseId: courseId.data, file: req.file.buffer }));
  });

  // ?mine=1 needs no handling: every list is already limited to what the signed-in user may see.
  app.get('/batches', requireAuth(), async (req, res) => {
    res.json(await listBatches(db, req.user!));
  });

  app.get('/batches/:batchId', requireAuth(), async (req, res) => {
    res.json(await getBatch(db, batchIdOf(req), req.user!));
  });

  app.post('/batches/:batchId/submit', requireAuth('CENTRE'), async (req, res) => {
    const batchId = batchIdOf(req);
    res.json(await submitBatch(db, { batchId, user: req.user!, correlationId: req.correlationId }));
  });

  return app;
}
