// One JSON line per entry. The correlation id of the current request or event is added automatically.
import { AsyncLocalStorage } from 'node:async_hooks';

export const correlation = new AsyncLocalStorage<{ correlationId: string }>();

type Fields = Record<string, unknown>;

function serialise(_key: string, value: unknown) {
  return value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value;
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
