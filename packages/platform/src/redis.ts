import './env';
import { Redis } from 'ioredis';
import { log } from './log';

let shared: Redis | undefined;

export function redisUrl(): string {
  return process.env.REDIS_URL || 'redis://localhost:6379/0';
}

/**
 * The shared client. Never run blocking commands on it: use getRedis().duplicate().
 * BullMQ needs its own connection too: getRedis().duplicate({ maxRetriesPerRequest: null }).
 */
export function getRedis(): Redis {
  if (!shared) {
    shared = new Redis(redisUrl(), { protocol: 2 });
    shared.on('error', (err) => log('redis').warn('redis connection error', { error: err.message }));
  }
  return shared;
}

/** For /health: undefined when this process never asked for Redis. */
export function sharedRedis(): Redis | undefined {
  return shared;
}
