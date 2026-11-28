-- Included by init.sql once per database: a schema per service, owned by that service's role and
-- closed to the others, with the outbox and inbox tables of packages/platform/src/tables.ts.
DO $$
DECLARE
  s text;
  owner_role text;
BEGIN
  FOREACH s IN ARRAY ARRAY['identity', 'batch', 'workflow', 'issuance', 'verification'] LOOP
    owner_role := 'svc_' || s;
    EXECUTE format('CREATE SCHEMA IF NOT EXISTS %I AUTHORIZATION %I', s, owner_role);
    -- Drizzle's migrate() runs CREATE SCHEMA IF NOT EXISTS, which Postgres refuses without this,
    -- even when the schema exists. It gives no access to another service's schema.
    EXECUTE format('GRANT CREATE ON DATABASE %I TO %I', current_database(), owner_role);

    EXECUTE format('CREATE TABLE IF NOT EXISTS %I.outbox (
      event_id uuid PRIMARY KEY,
      type text NOT NULL,
      aggregate_id text NOT NULL,
      aggregate_version integer NOT NULL,
      payload jsonb NOT NULL,
      correlation_id text NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      published_at timestamptz
    )', s);
    EXECUTE format('CREATE INDEX IF NOT EXISTS outbox_unpublished ON %I.outbox (occurred_at, aggregate_version) WHERE published_at IS NULL', s);

    EXECUTE format('CREATE TABLE IF NOT EXISTS %I.inbox (
      consumer text NOT NULL,
      event_id uuid NOT NULL,
      processed_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (consumer, event_id)
    )', s);

    EXECUTE format('ALTER TABLE %I.outbox OWNER TO %I', s, owner_role);
    EXECUTE format('ALTER TABLE %I.inbox OWNER TO %I', s, owner_role);
  END LOOP;
END
$$;
