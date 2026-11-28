// Real drizzle on a stand-in client whose every query fails the way node-postgres reports a refusal.
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { vi } from 'vitest';

export const holders = pgTable('holders', { name: text('name'), phone: text('phone'), token: text('token') });

export function failingDb(code: string, message: string, detail?: string) {
  const client = {
    query: async () => {
      throw Object.assign(new Error(message), { name: 'error', code, detail });
    },
  };
  return drizzle(client as never);
}

/** Silences stdout and stderr and returns what was written to them. Undo with vi.restoreAllMocks(). */
export function captureLogs() {
  const lines: string[] = [];
  const keep = (chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(keep);
  vi.spyOn(process.stderr, 'write').mockImplementation(keep);
  return () => lines.join('');
}
