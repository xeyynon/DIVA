// One JSON line per entry. The correlation id of the current request or event is added automatically.
import { AsyncLocalStorage } from 'node:async_hooks';

export const correlation = new AsyncLocalStorage<{ correlationId: string }>();

type Fields = Record<string, unknown>;

// A failed drizzle query puts its values into the error message (the line after the query starts with
// "params:"), and from there into the stack. They hold names, phone numbers and private tokens, so every
// string is cleaned here, however it was passed in.
const QUERY_VALUES = /(Failed query: [\s\S]*?\nparams:)[\s\S]*$/;
const STACK_FRAME = /^\s+at .+:\d+:\d+\)?$/;

/** Errors are logged as name, message, database code and stack frames only: no cause, detail or params. */
function describe(err: Error) {
  const code = (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
  const frames = (err.stack ?? '').split(err.message).join('').split('\n').filter((line) => STACK_FRAME.test(line));
  return { name: err.name, message: err.message, code, stack: frames.join('\n') };
}

function serialise(_key: string, value: unknown) {
  if (value instanceof Error) return describe(value);
  return typeof value === 'string' ? value.replace(QUERY_VALUES, '$1 [removed]') : value;
}

function write(service: string, level: 'info' | 'warn' | 'error', msg: string, fields: Fields = {}) {
  const store = correlation.getStore();
  const line = JSON.stringify(
    {
      ts: new Date().toISOString(),
      level,
      service,
      msg,
      ...(store ? { correlation_id: store.correlationId } : {}),
      ...fields,
    },
    serialise,
  );
  (level === 'info' ? process.stdout : process.stderr).write(line + '\n');
}

/** Never pass passwords, tokens, API keys or phone numbers in `fields`. */
export function log(service: string) {
  return {
    info: (msg: string, fields?: Fields) => write(service, 'info', msg, fields),
    warn: (msg: string, fields?: Fields) => write(service, 'warn', msg, fields),
    error: (msg: string, fields?: Fields) => write(service, 'error', msg, fields),
  };
}
