// Shared constants. Changing anything here is a contract change: only the lead edits this file.

export const SERVICES = ['identity', 'batch', 'workflow', 'issuance', 'verification', 'simulators'] as const;
export type ServiceName = (typeof SERVICES)[number];

/**
 * Default local ports. The full-stack docker compose publishes every service on the same number on the host,
 * so each API is reachable directly (http://localhost:4001/...) and through the web app's proxy (WEB_PROXY).
 */
export const PORTS = {
  identity: 4000,
  batch: 4001,
  workflow: 4002,
  issuance: 4003,
  verification: 4004,
  simulators: 4090,
  web: 5173,
  postgres: 5432,
  redis: 6379,
} as const;

/**
 * The web app (5173) forwards these path prefixes to a service and strips the prefix, so the browser has one origin:
 * GET http://localhost:5173/api/verify/verify/DIVA-2026-000123  ->  verification GET /verify/DIVA-2026-000123
 */
export const WEB_PROXY = {
  '/api/identity': 'identity',
  '/api/batch': 'batch',
  '/api/workflow': 'workflow',
  '/api/issuance': 'issuance',
  '/api/verify': 'verification',
} as const;

/** One Postgres database `diva`; each service owns exactly one schema and has its own DB user. */
export const DB_SCHEMAS = {
  identity: 'identity',
  batch: 'batch',
  workflow: 'workflow',
  issuance: 'issuance',
  verification: 'verification',
} as const;

/** Each producer appends to its own Redis Stream. Consumers read with a consumer group named after themselves. */
export const STREAMS = {
  batch: 'diva.events.batch',
  workflow: 'diva.events.workflow',
  issuance: 'diva.events.issuance',
} as const;

/** BullMQ queue names (retry work, not events). */
export const QUEUES = {
  delivery: 'diva.delivery', // WhatsApp, then SMS fallback (issuance)
  partnerWebhooks: 'diva.partner-webhooks', // signed cancel/replace notices (verification)
} as const;

/** Who consumes what. Consumer group name = consuming service name. */
export const SUBSCRIPTIONS: Record<string, string[]> = {
  workflow: [STREAMS.batch],
  batch: [STREAMS.workflow],
  issuance: [STREAMS.batch, STREAMS.workflow],
  verification: [STREAMS.issuance],
};

export const LIMITS = {
  partnerBulkMax: 1000, // numbers per POST /partner/verify
  districtQuorum: 2, // distinct district officers who must approve
} as const;

/** Certificate number format: DIVA-<year>-<6 digits>, e.g. DIVA-2026-000123. */
export const CERT_NUMBER_RE = /^DIVA-\d{4}-\d{6}$/;

/** Headers */
export const HEADERS = {
  correlationId: 'x-correlation-id',
  apiKey: 'x-api-key',
  signature: 'x-diva-signature', // "sha256=<hex HMAC of `${timestamp}.${rawBody}`>"
  timestamp: 'x-diva-timestamp', // unix seconds; receivers reject if older than 300 s
} as const;
