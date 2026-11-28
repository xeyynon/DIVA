// HTTP routes of the verification service (contract: packages/contracts/src/http.ts, "verification :4004").
import { eq } from 'drizzle-orm';
import { HEADERS, LIMITS, PartnerVerifyBody } from '@diva/contracts';
import { createApp, HttpError, log, type Db } from '@diva/platform';
import { partners } from './db/schema';
import type { IssuerPublicKey } from './domain/credential';
import { hashApiKey } from './domain/partner-policy';
import type { RateLimiter, TakeResult } from './domain/token-bucket';
import { recordPartnerChecks, verifyNumbers } from './verify';

export type VerificationAppDeps = { db: Db; publicKey: IssuerPublicKey; limiter: RateLimiter };

/** Redis being down must give a quick 503, not a hanging request. */
async function takeWithin(limiter: RateLimiter, partnerId: string, ms = 1_000): Promise<TakeResult> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      limiter.take(partnerId),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
  } catch (err) {
    log('verification').error('rate limiter unavailable', { error: (err as Error).message });
    throw new HttpError(503, 'UNAVAILABLE', 'Partner verification is temporarily unavailable');
  } finally {
    clearTimeout(timer);
  }
}

export function createVerificationApp({ db, publicKey, limiter }: VerificationAppDeps) {
  const app = createApp('verification');

  app.get('/verify/:number', async (req, res) => {
    const [result] = await verifyNumbers(db, publicKey, [String(req.params.number)]);
    res.setHeader('cache-control', 'no-store'); // a cancellation must show at once
    res.json(result);
  });

  app.post('/partner/verify', async (req, res) => {
    const apiKey = req.get(HEADERS.apiKey);
    const [partner] = apiKey
      ? await db.select({ partnerId: partners.partnerId }).from(partners).where(eq(partners.apiKeyHash, hashApiKey(apiKey)))
      : [];
    if (!partner) throw new HttpError(401, 'UNAUTHENTICATED', `A valid ${HEADERS.apiKey} header is required`);

    const allowance = await takeWithin(limiter, partner.partnerId);
    if (!allowance.allowed) {
      res.setHeader('retry-after', String(allowance.retryAfterSec));
      throw new HttpError(429, 'RATE_LIMITED', `Too many requests; retry after ${allowance.retryAfterSec} s`);
    }

    const given = (req.body as { numbers?: unknown } | undefined)?.numbers;
    if (Array.isArray(given) && given.length > LIMITS.partnerBulkMax) {
      throw new HttpError(413, 'TOO_MANY_ITEMS', `At most ${LIMITS.partnerBulkMax} numbers per request`);
    }
    const { numbers } = PartnerVerifyBody.parse(req.body);
    const results = await verifyNumbers(db, publicKey, numbers);
    // Recorded before answering: a partner that got an answer is certain to be told about later changes.
    await recordPartnerChecks(db, partner.partnerId, results);
    res.json({ results });
  });

  return app;
}
