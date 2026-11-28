// Partner API policy values. docs/API.md quotes these; change them here and tell DOCS (role file "Values for DOCS").
import { createHash } from 'node:crypto';

/** Token bucket per partner (API key). Cost is per request, not per number: a 1000-number request costs 1. */
export const PARTNER_RATE_LIMIT = { capacity: 20, refillPerSec: 10, costPerRequest: 1 } as const;

/** Webhook retries: attempt 1 at once, then delays doubling from 2 s, capped at 5 min (about 24 h in all). */
export const WEBHOOK_RETRY = { attempts: 300, baseDelayMs: 2_000, maxDelayMs: 300_000, timeoutMs: 5_000 } as const;

/** Delay before retry number `attemptsMade` (1 = the first retry): 2 s, 4 s, 8 s, ... capped at maxDelayMs. */
export function webhookBackoffMs(attemptsMade: number): number {
  const n = Math.max(1, Math.floor(attemptsMade));
  return Math.min(WEBHOOK_RETRY.maxDelayMs, WEBHOOK_RETRY.baseDelayMs * 2 ** (n - 1));
}

/**
 * API keys: opaque strings sent in `x-api-key`. Only the SHA-256 hex of a key is stored; the plain key is shown
 * once when it is created. Demo seed keys are `test-partner-<letter>` (test-partner-a, test-partner-b).
 */
export const API_KEY_MIN_LENGTH = 12;

export function hashApiKey(apiKey: string): string {
  return createHash('sha256').update(apiKey, 'utf8').digest('hex');
}
