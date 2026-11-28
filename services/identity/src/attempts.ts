// After a few wrong passwords for one user name, sign-in for that name answers 429 for a while.
import { createHash } from 'node:crypto';
import { log, type getRedis } from '@diva/platform';

export const LOGIN_LIMIT = { failures: 5, seconds: 60 };

export type LoginAttempts = {
  /** Counts a try before the password is checked: 0 if it may go ahead, otherwise the seconds to wait. */
  start(username: string): Promise<number>;
  /** The password was right: forget the count. */
  succeeded(username: string): Promise<void>;
};

/** Redis being unreachable must not stop people signing in: the limit is then skipped, and logged. */
async function orSkip<T>(work: Promise<T>, otherwise: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 1000);
      }),
    ]);
  } catch (err) {
    log('identity').warn('sign-in limit unavailable', { error: (err as Error).message });
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}

export function redisLoginAttempts(redis: ReturnType<typeof getRedis>, limit = LOGIN_LIMIT): LoginAttempts {
  // Hashed: the key stays short whatever was typed, and user names are not stored.
  const key = (username: string) => `diva:login:${createHash('sha256').update(username).digest('hex')}`;

  async function count(username: string) {
    // Counted atomically before checking, so guesses sent at the same moment cannot all get through.
    const replies = await redis.multi().incr(key(username)).expire(key(username), limit.seconds, 'NX').ttl(key(username)).exec();
    const tries = Number(replies?.[0]?.[1]);
    // The wait runs from the last allowed try; later tries do not extend it.
    if (tries === limit.failures) await redis.expire(key(username), limit.seconds);
    return tries > limit.failures ? Math.max(1, Number(replies?.[2]?.[1])) : 0;
  }

  return {
    start: (username) => orSkip(count(username), 0),
    succeeded: (username) => orSkip(redis.del(key(username)).then(() => {}), undefined),
  };
}
