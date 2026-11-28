import { describe, it, expect } from 'vitest';
import { hashApiKey, webhookBackoffMs, WEBHOOK_RETRY } from '../src/domain/partner-policy';

describe('partner policy', () => {
  it('webhook backoff: 2 s, 4 s, 8 s ... capped at 5 min', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(webhookBackoffMs)).toEqual([2000, 4000, 8000, 16000, 32000, 64000, 128000]);
    expect(webhookBackoffMs(9)).toBe(300_000);
    expect(webhookBackoffMs(50)).toBe(WEBHOOK_RETRY.maxDelayMs);
    expect(webhookBackoffMs(0)).toBe(2000);
    expect(WEBHOOK_RETRY.attempts).toBe(300);
    const hours = Array.from({ length: 299 }, (_, i) => webhookBackoffMs(i + 1)).reduce((a, b) => a + b, 0) / 3_600_000;
    expect(hours).toBeGreaterThan(23);
    expect(hours).toBeLessThan(25);
  });

  it('API keys are stored as SHA-256 hex, never in plain text', () => {
    const h = hashApiKey('test-partner-a');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain('test-partner-a');
    expect(hashApiKey('test-partner-a')).toBe(h);
    expect(hashApiKey('test-partner-b')).not.toBe(h);
  });
});
