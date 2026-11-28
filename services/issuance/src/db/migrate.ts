// Creates the issuance tables. Idempotent, and safe when several instances start at once (advisory lock).
import type pg from 'pg';

const DDL = `
CREATE SEQUENCE IF NOT EXISTS issuance.certificate_number_seq;

CREATE TABLE IF NOT EXISTS issuance.batch_submissions (
  batch_id text NOT NULL,
  version integer NOT NULL,
  centre_id text NOT NULL,
  district text NOT NULL,
  course_id text NOT NULL,
  course_name text NOT NULL,
  rule_version_id text NOT NULL,
  candidates jsonb NOT NULL,
  PRIMARY KEY (batch_id, version)
);

CREATE TABLE IF NOT EXISTS issuance.certificates (
  certificate_id uuid PRIMARY KEY,
  certificate_number text NOT NULL CONSTRAINT certificates_number_unique UNIQUE,
  batch_id text NOT NULL,
  candidate_id text NOT NULL,
  course_id text NOT NULL,
  course_name text NOT NULL,
  holder_name text NOT NULL,
  phone text NOT NULL,
  rule_version_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('VALID','CANCELLED','REPLACED')),
  version integer NOT NULL,
  issued_at timestamptz NOT NULL,
  credential_jws text NOT NULL,
  download_token text NOT NULL,
  correlation_id text NOT NULL,
  replaces_number text,
  replaced_by_number text,
  status_reason text,
  status_by text,
  status_at timestamptz,
  delivery_state text NOT NULL CHECK (delivery_state IN ('PENDING','DELIVERED_WHATSAPP','DELIVERED_SMS','FAILED')),
  delivery_attempts integer NOT NULL DEFAULT 0,
  delivery_inflight text,
  delivery_error text,
  delivery_queued_at timestamptz
);

-- A batch issues one original certificate per candidate, however often its approval is handled.
-- Replacements (replaces_number set) are further certificates of the same candidate and batch.
CREATE UNIQUE INDEX IF NOT EXISTS certificates_batch_candidate
  ON issuance.certificates (batch_id, candidate_id) WHERE replaces_number IS NULL;
-- Never two valid certificates for one candidate and course.
CREATE UNIQUE INDEX IF NOT EXISTS certificates_one_valid
  ON issuance.certificates (candidate_id, course_id) WHERE status = 'VALID';
CREATE INDEX IF NOT EXISTS certificates_batch ON issuance.certificates (batch_id);
CREATE INDEX IF NOT EXISTS certificates_delivery_due
  ON issuance.certificates (delivery_queued_at) WHERE delivery_state = 'PENDING' AND status = 'VALID';

-- Who asked for a failed delivery to be sent again, when, and what had failed. A log: no foreign key, so a
-- reset of the certificates table (tests, also those of older code) is not blocked by it.
CREATE TABLE IF NOT EXISTS issuance.delivery_resends (
  certificate_id uuid NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  correlation_id text NOT NULL,
  failed_attempts integer NOT NULL,
  failed_error text
);
CREATE INDEX IF NOT EXISTS delivery_resends_certificate ON issuance.delivery_resends (certificate_id);

-- Eligible candidates of an approved batch who got no certificate, and whose certificate stood in the way.
CREATE TABLE IF NOT EXISTS issuance.withheld (
  batch_id text NOT NULL,
  candidate_id text NOT NULL,
  full_name text NOT NULL,
  existing_certificate_number text NOT NULL,
  existing_holder_name text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, candidate_id)
);
`;

export async function migrate(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('diva.issuance.migrate'))");
    await client.query(DDL);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
