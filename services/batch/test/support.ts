// Helpers for tests against a real Postgres. No Redis: events are read from the outbox
// and handed to consumers directly.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Envelope, JwtClaims } from '@diva/contracts';

/** DB tests run only with DIVA_INTEGRATION=1, like the platform's. */
export const integration = process.env.DIVA_INTEGRATION === '1';

/** Never the demo database: these tests add courses and batches. Call before createDb. */
export function useTestDatabase(): void {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/diva_bw';
  process.env.JWT_SECRET = 'test-only-jwt-secret-for-automated-tests';
}

export function bearer(claims: JwtClaims): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 600;
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp })}`;
  const signature = createHmac('sha256', process.env.JWT_SECRET!).update(body).digest('base64url');
  return `Bearer ${body}.${signature}`;
}

/** Fresh ids per call, so tests never see each other's rows and nothing needs deleting. */
export function people() {
  const tag = randomUUID().slice(0, 8);
  const district = `District-${tag}`;
  const centre: JwtClaims = { sub: `centre-${tag}`, name: 'Test centre', role: 'CENTRE', district, centreId: `C-${tag}` };
  const officer = (n: number, where = district): JwtClaims => ({
    sub: `officer-${n}-${tag}`,
    name: `Test officer ${n}`,
    role: 'DISTRICT_OFFICER',
    district: where,
  });
  const state: JwtClaims = { sub: `state-${tag}`, name: 'Test state officer', role: 'STATE_OFFICER' };
  return { tag, district, centre, officer, state };
}

export const sampleSheet = (name: string) => readFileSync(new URL(`../seed/${name}`, import.meta.url));

export function envelope(
  type: string,
  aggregateId: string,
  version: number,
  payload: unknown,
  producer: Envelope['producer'],
): Envelope & { type: never; payload: never } {
  return {
    event_id: randomUUID(),
    type: type as never,
    aggregate_id: aggregateId,
    aggregate_version: version,
    occurred_at: new Date().toISOString(),
    correlation_id: randomUUID(),
    producer,
    payload: payload as never,
  };
}
