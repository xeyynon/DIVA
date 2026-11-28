import { describe, it, expect } from 'vitest';
import { bucketConfigFromEnv, createMemoryRateLimiter, takeTokens, type BucketState } from '../src/domain/token-bucket';

const cfg = { capacity: 3, refillPerSec: 1 };

describe('takeTokens (pure arithmetic shared with the Lua script)', () => {
  it('a new bucket starts full and allows `capacity` requests, then refuses', () => {
    let state: BucketState | null = null;
    const allowed: boolean[] = [];
    for (let i = 0; i < 4; i++) {
      const step = takeTokens(state, cfg, 0);
      state = step.state;
      allowed.push(step.result.allowed);
    }
    expect(allowed).toEqual([true, true, true, false]);
  });

  it('refills over time and never above capacity', () => {
    const empty = { tokens: 0, updatedMs: 0 };
    expect(takeTokens(empty, cfg, 999).result.allowed).toBe(false);
    expect(takeTokens(empty, cfg, 1000).result.allowed).toBe(true);
    expect(takeTokens(empty, cfg, 1_000_000).state.tokens).toBe(cfg.capacity - 1);
  });

  it('Retry-After is a whole number of seconds, at least 1', () => {
    expect(takeTokens({ tokens: 0.99, updatedMs: 0 }, cfg, 0).result.retryAfterSec).toBe(1);
    expect(takeTokens({ tokens: 0, updatedMs: 0 }, { capacity: 10, refillPerSec: 0.25 }, 0).result.retryAfterSec).toBe(4);
    expect(takeTokens({ tokens: 0, updatedMs: 0 }, cfg, 0, 3).result.retryAfterSec).toBe(3);
  });

  it('a refused request does not consume tokens', () => {
    const { state } = takeTokens({ tokens: 0.5, updatedMs: 0 }, cfg, 0);
    expect(state.tokens).toBe(0.5);
  });

  it('a clock going backwards does not add tokens', () => {
    expect(takeTokens({ tokens: 0, updatedMs: 5000 }, cfg, 1000).state.tokens).toBe(0);
  });
});

describe('memory limiter', () => {
  it('keys are independent: one partner exhausted, the other unaffected', async () => {
    const limiter = createMemoryRateLimiter(cfg, () => 0);
    for (let i = 0; i < 3; i++) expect((await limiter.take('test-partner-a')).allowed).toBe(true);
    expect((await limiter.take('test-partner-a')).allowed).toBe(false);
    expect((await limiter.take('test-partner-b')).allowed).toBe(true);
  });
});

describe('bucketConfigFromEnv', () => {
  it('defaults and validation', () => {
    expect(bucketConfigFromEnv({})).toEqual({ capacity: 20, refillPerSec: 10 });
    expect(bucketConfigFromEnv({ PARTNER_RATE_CAPACITY: '5', PARTNER_RATE_REFILL_PER_SEC: '0.5' })).toEqual({ capacity: 5, refillPerSec: 0.5 });
    expect(() => bucketConfigFromEnv({ PARTNER_RATE_CAPACITY: 'x' })).toThrow();
    expect(() => bucketConfigFromEnv({ PARTNER_RATE_REFILL_PER_SEC: '0' })).toThrow();
  });
});
