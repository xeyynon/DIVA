// Creates the verification tables. Idempotent, and safe when several instances start at once (advisory lock).
import type pg from 'pg';

const DDL = `
CREATE TABLE IF NOT EXISTS verification.cert_status (
  certificate_number text PRIMARY KEY,
  certificate_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('VALID','CANCELLED','REPLACED')),
  status_version integer NOT NULL,
  status_at timestamptz NOT NULL,
  replaced_by text,
  credential_jws text
);

CREATE TABLE IF NOT EXISTS verification.partners (
  partner_id text PRIMARY KEY,
  name text NOT NULL,
  api_key_hash text NOT NULL UNIQUE,
  webhook_url text NOT NULL,
  webhook_secret text NOT NULL
);

CREATE TABLE IF NOT EXISTS verification.partner_checks (
  partner_id text NOT NULL,
  certificate_number text NOT NULL,
  saw_not_final boolean NOT NULL,
  last_checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (partner_id, certificate_number)
);
CREATE INDEX IF NOT EXISTS partner_checks_number ON verification.partner_checks (certificate_number);
CREATE INDEX IF NOT EXISTS partner_checks_recent ON verification.partner_checks (last_checked_at);

CREATE TABLE IF NOT EXISTS verification.webhook_deliveries (
  webhook_id uuid PRIMARY KEY,
  partner_id text NOT NULL,
  certificate_number text NOT NULL,
  type text NOT NULL,
  replaced_by text,
  occurred_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING','DELIVERED','FAILED')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  queued_at timestamptz,
  delivered_at timestamptz,
  -- one notice per partner, certificate and change, however often the event is handled
  UNIQUE (partner_id, certificate_number, type)
);
CREATE INDEX IF NOT EXISTS webhook_due ON verification.webhook_deliveries (queued_at) WHERE status = 'PENDING';
`;

export async function migrate(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('diva.verification.migrate'))");
    await client.query(DDL);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
