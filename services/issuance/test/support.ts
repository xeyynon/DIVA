// Helpers for the tests that use real Postgres and Redis (npm run dev:infra; DIVA_INTEGRATION=1).
// They only ever touch the ISSUANCE+VERIFY development database and Redis index, whatever .env says.
import { randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { STREAMS, type CandidateDecision, type EventPayload, type EventType, type JwtClaims } from '@diva/contracts';
import { createDb, getRedis } from '@diva/platform';
import { migrate } from '../src/db/migrate';
import { lockTestInfra } from './test-lock';

export const enabled = process.env.DIVA_INTEGRATION === '1';
export const DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/diva_iv';
export const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/3';

export function useTestInfra() {
  process.env.DATABASE_URL = DATABASE_URL;
  process.env.REDIS_URL = REDIS_URL;
}

export async function freshIssuanceDb() {
  useTestInfra();
  if (!/\/diva_iv$/.test(DATABASE_URL) || !/\/3$/.test(REDIS_URL)) {
    throw new Error('integration tests only reset the diva_iv database and Redis index 3');
  }
  const opened = createDb('issuance');
  const unlock = await lockTestInfra(opened.pool);
  await migrate(opened.pool);
  await opened.pool.query(
    'TRUNCATE issuance.withheld, issuance.delivery_resends, issuance.certificates, issuance.batch_submissions, issuance.outbox, issuance.inbox',
  );
  const redis = getRedis();
  const queues = await redis.keys('bull:diva.*');
  await redis.del(STREAMS.batch, STREAMS.workflow, STREAMS.issuance, ...queues);
  const close = async () => {
    await unlock();
    await opened.pool.end();
  };
  return { ...opened, close };
}

export const TEST_JWT_SECRET = 'test-only-jwt-secret-0123456789abcdef';

/** An Authorization header value for a signed-in test user. */
export async function bearer(claims: Omit<JwtClaims, 'sub' | 'name'>) {
  const token = await new SignJWT({ name: 'Test User', ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('test-user')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(TEST_JWT_SECRET));
  return `Bearer ${token}`;
}

export async function testIssuerJwk() {
  const { privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  return JSON.stringify({ ...(await exportJWK(privateKey)), kid: 'test-kid' });
}

export async function until(check: () => Promise<boolean> | boolean, timeoutMs = 20_000, what = 'condition') {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`${what} not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function candidates(count: number, prefix: string, ineligible = 0): CandidateDecision[] {
  return Array.from({ length: count + ineligible }, (_, i) => ({
    candidateId: `${prefix}-${String(i + 1).padStart(3, '0')}`,
    fullName: `Test Person ${i + 1}`,
    phone: `+9100000${String(i + 1).padStart(5, '0')}`,
    attendancePct: i < count ? 90 : 10,
    marks: i < count ? 80 : 5,
    eligible: i < count,
    reasons: i < count ? [] : ['attendance 10% < 75% (rule v1)'],
  }));
}

export function submission(batchId: string, list: CandidateDecision[], extra: Partial<EventPayload<'BatchSubmitted'>> = {}) {
  return {
    batchId,
    centreId: 'C-TEST-01',
    district: 'North',
    courseId: 'course-test',
    courseName: 'Sample Course',
    ruleVersionId: 'rv-test-1',
    ruleVersion: 1,
    candidates: list,
    submittedBy: 'test-centre',
    ...extra,
  };
}

export const approval = (batchId: string, submissionVersion = 1) => ({
  batchId,
  submissionVersion,
  districtApproverIds: ['test-officer-1', 'test-officer-2'],
  stateApproverId: 'test-state-1',
});

/** Appends an event to a producer's stream the way its relay would. */
export async function publish<T extends EventType>(
  producer: keyof typeof STREAMS,
  type: T,
  aggregateId: string,
  aggregateVersion: number,
  payload: EventPayload<T>,
) {
  const envelope = {
    event_id: randomUUID(),
    type,
    aggregate_id: aggregateId,
    aggregate_version: aggregateVersion,
    occurred_at: new Date().toISOString(),
    correlation_id: `test-${randomUUID()}`,
    producer,
    payload,
  };
  await getRedis().xadd(STREAMS[producer], '*', 'envelope', JSON.stringify(envelope));
  return envelope;
}
