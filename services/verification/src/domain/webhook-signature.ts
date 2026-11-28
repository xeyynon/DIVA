// Partner webhook signature: header x-diva-signature = "sha256=<hex HMAC-SHA256 of `${timestamp}.${rawBody}`>",
// header x-diva-timestamp = unix seconds. Receivers reject timestamps older than 300 s.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_PREFIX = 'sha256=';
export const MAX_AGE_SECONDS = 300;

export function signWebhook(secret: string, timestamp: number, rawBody: string): string {
  const hex = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `${SIGNATURE_PREFIX}${hex}`;
}

/** Serialise once and sign that exact string: the body sent must be byte-identical to the body signed. */
export function buildSignedRequest(secret: string, body: unknown, nowSeconds: number) {
  const rawBody = JSON.stringify(body);
  return { rawBody, timestamp: nowSeconds, signature: signWebhook(secret, nowSeconds, rawBody) };
}

export type SignatureCheck = { ok: true } | { ok: false; reason: 'malformed' | 'stale' | 'mismatch' };

/** For receivers and tests. `timestamp` is the header value as sent. */
export function verifyWebhookSignature(
  secret: string,
  signatureHeader: string | undefined,
  timestampHeader: string | undefined,
  rawBody: string,
  nowSeconds: number,
  maxAgeSeconds = MAX_AGE_SECONDS,
): SignatureCheck {
  if (!signatureHeader?.startsWith(SIGNATURE_PREFIX) || !timestampHeader || !/^\d+$/.test(timestampHeader)) {
    return { ok: false, reason: 'malformed' };
  }
  const timestamp = Number(timestampHeader);
  if (Math.abs(nowSeconds - timestamp) > maxAgeSeconds) return { ok: false, reason: 'stale' };
  const expected = Buffer.from(signWebhook(secret, timestamp, rawBody));
  const given = Buffer.from(signatureHeader);
  // timingSafeEqual throws on different lengths, so compare lengths first.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'mismatch' };
  return { ok: true };
}
