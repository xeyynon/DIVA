// In-memory stand-in for the parts of a drizzle transaction the library uses. Unit tests only:
// the real constraints are covered by integration.test.ts against Postgres.
import type { Db, Tx } from '../db';

export function fakeDb() {
  const committed: Record<string, unknown>[] = [];
  const db = {
    async transaction<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
      const pending: Record<string, unknown>[] = [];
      const key = (r: Record<string, unknown>) => `${r.consumer}:${r.eventId}`;
      const tx = {
        insert: () => ({
          values(row: Record<string, unknown>) {
            const duplicate = () => 'consumer' in row && [...committed, ...pending].some((r) => key(r) === key(row));
            const add = () => {
              pending.push(row);
              return [row];
            };
            return {
              onConflictDoNothing: () => ({ returning: async () => (duplicate() ? [] : add()) }),
              then: (resolve: (v: unknown) => void) => resolve(add()),
            };
          },
        }),
      };
      const result = await run(tx as unknown as Tx);
      committed.push(...pending); // reached only if run() did not throw: a rollback keeps nothing
      return result;
    },
  };
  return { db: db as unknown as Db, committed };
}
