// @diva/platform: what every service builds on (database, outbox/inbox events, HTTP app, auth, logs).
import './env';

export { createApp } from './app';
export { requireAuth } from './auth';
export { consume, DEAD_STREAM, type ConsumeOptions, type EventHandler, type EventHandlers } from './consume';
export { createDb, type Db, type DbSchema, type Tx } from './db';
export { HttpError } from './errors';
export { writeEvent, type NewEvent } from './events';
export { log } from './log';
export { getRedis } from './redis';
export { startRelay, type Producer } from './relay';
export { inboxTable, outboxTable } from './tables';
