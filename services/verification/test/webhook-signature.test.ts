import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { buildSignedRequest, signWebhook, verifyWebhookSignature } from '../src/domain/webhook-signature';

const secret = 'test-webhook-secret-a';
const ts = 1_800_000_000;
const body = { webhookId: 'w1', type: 'CertificateCancelled', certificateNumber: 'DIVA-2026-000123', occurredAt: '2026-11-28T10:00:00.000Z' };

describe('webhook signature', () => {
  it('is sha256=<hex HMAC of "${timestamp}.${rawBody}">', () => {
    const raw = JSON.stringify(body);
    const expected = createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
    expect(signWebhook(secret, ts, raw)).toBe(`sha256=${expected}`);
  });

  it('the signed rawBody is the exact string to send', () => {
    const req = buildSignedRequest(secret, body, ts);
    expect(req.rawBody).toBe(JSON.stringify(body));
    expect(verifyWebhookSignature(secret, req.signature, String(ts), req.rawBody, ts)).toEqual({ ok: true });
  });

  it('rejects a changed body, a wrong secret and a changed timestamp', () => {
    const req = buildSignedRequest(secret, body, ts);
    expect(verifyWebhookSignature(secret, req.signature, String(ts), req.rawBody.replace('000123', '000124'), ts)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifyWebhookSignature('test-other', req.signature, String(ts), req.rawBody, ts)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifyWebhookSignature(secret, req.signature, String(ts + 1), req.rawBody, ts)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('accepts exactly 300 s old, rejects 301 s', () => {
    const req = buildSignedRequest(secret, body, ts);
    expect(verifyWebhookSignature(secret, req.signature, String(ts), req.rawBody, ts + 300).ok).toBe(true);
    expect(verifyWebhookSignature(secret, req.signature, String(ts), req.rawBody, ts + 301)).toEqual({ ok: false, reason: 'stale' });
  });

  it('malformed or truncated headers fail without throwing', () => {
    const req = buildSignedRequest(secret, body, ts);
    expect(verifyWebhookSignature(secret, undefined, String(ts), req.rawBody, ts).ok).toBe(false);
    expect(verifyWebhookSignature(secret, req.signature, undefined, req.rawBody, ts).ok).toBe(false);
    expect(verifyWebhookSignature(secret, req.signature, '12abc', req.rawBody, ts).ok).toBe(false);
    expect(verifyWebhookSignature(secret, req.signature.slice(0, 20), String(ts), req.rawBody, ts)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifyWebhookSignature(secret, 'md5=abc', String(ts), req.rawBody, ts)).toEqual({ ok: false, reason: 'malformed' });
  });
});
