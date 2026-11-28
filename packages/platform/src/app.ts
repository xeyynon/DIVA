// The Express app every service starts from: JSON body, correlation id, request log, /health, errors.
import './env';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HEADERS, type ErrorCode, type ServiceName } from '@diva/contracts';
import express from 'express';
import { ZodError } from 'zod';
import { pools } from './db';
import { HttpError } from './errors';
import { correlation, log } from './log';
import { sharedRedis } from './redis';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** From x-correlation-id, or generated. Pass it to writeEvent. */
      correlationId: string;
      /** The bytes of a JSON body exactly as received, e.g. to check a webhook signature. */
      rawBody?: Buffer;
    }
  }
}

const SAFE_ID = /^[\w.:-]{1,128}$/;

// Postgres refusing a value the caller sent: a byte it cannot store (22021; 22P05 inside JSON), text
// of the wrong type (22P02) or too long (22001). Retrying cannot help, so these are not a 503.
const BAD_INPUT = new Set(['22021', '22P05', '22P02', '22001']);

/** The Postgres code sits on the error itself, or on its cause when drizzle wrapped it. */
function databaseCode(err: unknown): string | undefined {
  const { code, cause } = (err ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  const found = code ?? cause?.code;
  return typeof found === 'string' ? found : undefined;
}

function sendError(res: ServerResponse, status: number, code: ErrorCode, message: string, details?: unknown) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: { code, message, ...(details === undefined ? {} : { details }) } }));
}

function handleError(service: string, err: unknown, req: IncomingMessage, res: ServerResponse) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (err instanceof HttpError) return sendError(res, err.status, err.code, err.message, err.details);
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return sendError(res, 422, 'VALIDATION_FAILED', 'The request is not valid', details);
  }
  const status = Number((err as { status?: unknown } | null)?.status);
  if (status === 413) return sendError(res, 413, 'TOO_MANY_ITEMS', 'The request body is too large');
  if (status >= 400 && status < 500) {
    // e.g. malformed JSON. The contract gives VALIDATION_FAILED one status: 422.
    return sendError(res, 422, 'VALIDATION_FAILED', 'The request could not be read');
  }
  const code = databaseCode(err);
  if (code && BAD_INPUT.has(code)) {
    log(service).warn('request refused by the database', { method: req.method, url: req.url?.split('?')[0], code });
    return sendError(res, 422, 'VALIDATION_FAILED', 'The request holds a value that cannot be stored');
  }
  log(service).error('request failed', { method: req.method, url: req.url?.split('?')[0], error: err });
  sendError(res, 503, 'UNAVAILABLE', 'The service could not complete the request');
}

async function ok(check: () => Promise<unknown>): Promise<'ok' | 'down'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 1000);
      }),
    ]);
    return 'ok';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

export function createApp(service: ServiceName): express.Express {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    const given = req.get(HEADERS.correlationId);
    req.correlationId = given && SAFE_ID.test(given) ? given : randomUUID();
    res.setHeader(HEADERS.correlationId, req.correlationId);
    const started = Date.now();
    const path = req.path;
    correlation.run({ correlationId: req.correlationId }, () => {
      res.on('finish', () => {
        if (path === '/health') return;
        log(service).info('request', {
          method: req.method,
          path,
          status: res.statusCode,
          ms: Date.now() - started,
          correlation_id: req.correlationId,
        });
      });
      next();
    });
  });
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, body) => {
        (req as express.Request).rawBody = body;
      },
    }),
  );
  // The body parser reads the stream in callbacks, which can drop the async context: restore it.
  app.use((req, _res, next) => correlation.run({ correlationId: req.correlationId }, () => next()));

  // db / redis are 'ok' when this process has nothing of that kind to lose.
  app.get('/health', async (_req, res) => {
    const redis = sharedRedis();
    const [db, cache] = await Promise.all([
      ok(() => Promise.all([...pools].map((p) => p.query('SELECT 1')))),
      ok(async () => redis && (await redis.ping())),
    ]);
    res.json({ status: 'ok', service, db, redis: cache });
  });

  // Replace Express's final handler, so routes added after createApp() still get contract-shaped
  // 404s and errors without each service registering an error handler last.
  type Handle = (req: IncomingMessage, res: ServerResponse, done?: (err?: unknown) => void) => void;
  const target = app as unknown as { handle: Handle };
  const handle = target.handle;
  target.handle = (req, res, done) => {
    handle.call(app, req, res, done ?? ((err?: unknown) => {
      if (err) handleError(service, err, req, res);
      else sendError(res, 404, 'NOT_FOUND', 'No such route');
    }));
  };

  return app;
}
