// Per-API-key token bucket. The arithmetic lives in one pure function (unit-tested); the Redis version runs the
// same steps atomically in Lua so several verification instances share one bucket per key.
import type { Redis } from 'ioredis';
import { PARTNER_RATE_LIMIT } from './partner-policy';

export type BucketConfig = { capacity: number; refillPerSec: number };
export type BucketState = { tokens: number; updatedMs: number };
export type TakeResult = { allowed: boolean; remaining: number; retryAfterSec: number };

export function bucketConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BucketConfig {
  const capacity = Number(env.PARTNER_RATE_CAPACITY ?? PARTNER_RATE_LIMIT.capacity);
  const refillPerSec = Number(env.PARTNER_RATE_REFILL_PER_SEC ?? PARTNER_RATE_LIMIT.refillPerSec);
  if (!(capacity >= 1) || !(refillPerSec > 0)) throw new Error('PARTNER_RATE_CAPACITY must be >= 1 and PARTNER_RATE_REFILL_PER_SEC > 0');
  return { capacity, refillPerSec };
}

/** One step: refill for the time elapsed, then take `cost` tokens if there are enough. */
export function takeTokens(
  state: BucketState | null,
  cfg: BucketConfig,
  nowMs: number,
  cost: number = PARTNER_RATE_LIMIT.costPerRequest,
): { state: BucketState; result: TakeResult } {
  const prev = state ?? { tokens: cfg.capacity, updatedMs: nowMs };
  const elapsedSec = Math.max(0, nowMs - prev.updatedMs) / 1000;
  const tokens = Math.min(cfg.capacity, prev.tokens + elapsedSec * cfg.refillPerSec);
  if (tokens >= cost) {
    const left = tokens - cost;
    return { state: { tokens: left, updatedMs: nowMs }, result: { allowed: true, remaining: Math.floor(left), retryAfterSec: 0 } };
  }
  // Retry-After is a whole number of seconds, at least 1.
  const retryAfterSec = Math.max(1, Math.ceil((cost - tokens) / cfg.refillPerSec));
  return { state: { tokens, updatedMs: nowMs }, result: { allowed: false, remaining: Math.floor(tokens), retryAfterSec } };
}

export interface RateLimiter {
  /** `id` is the partner id (never the raw API key). */
  take(id: string, cost?: number): Promise<TakeResult>;
}

/** In-process limiter on the same arithmetic: for tests without Redis. */
export function createMemoryRateLimiter(cfg: BucketConfig, now: () => number = Date.now): RateLimiter {
  const buckets = new Map<string, BucketState>();
  return {
    async take(id, cost: number = PARTNER_RATE_LIMIT.costPerRequest) {
      const { state, result } = takeTokens(buckets.get(id) ?? null, cfg, now(), cost);
      buckets.set(id, state);
      return result;
    },
  };
}

// Lua mirror of takeTokens. Uses the Redis server clock (TIME) so instances with skewed clocks agree.
// Returns integers only (Redis truncates Lua floats): {allowed, remaining, retryAfterSec}.
// KEYS[1] bucket key; ARGV capacity, refillPerSec, cost.
export const TOKEN_BUCKET_LUA = `
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local h = redis.call('HMGET', KEYS[1], 'tokens', 'updated')
local tokens = tonumber(h[1])
local updated = tonumber(h[2])
if tokens == nil or updated == nil then
  tokens = capacity
  updated = now
end
local elapsed = math.max(0, now - updated) / 1000
tokens = math.min(capacity, tokens + elapsed * refill)
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry = math.max(1, math.ceil((cost - tokens) / refill))
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'updated', tostring(now))
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / refill * 1000) * 2)
return {allowed, math.floor(tokens), retry}
`;

export function createRedisRateLimiter(redis: Redis, cfg: BucketConfig, prefix = 'diva:ratelimit:partner:'): RateLimiter {
  return {
    async take(id, cost: number = PARTNER_RATE_LIMIT.costPerRequest) {
      const [allowed, remaining, retryAfterSec] = (await redis.eval(
        TOKEN_BUCKET_LUA,
        1,
        `${prefix}${id}`,
        cfg.capacity,
        cfg.refillPerSec,
        cost,
      )) as [number, number, number];
      return { allowed: allowed === 1, remaining, retryAfterSec };
    },
  };
}
