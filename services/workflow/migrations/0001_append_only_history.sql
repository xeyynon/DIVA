-- Votes and the audit log are history: rows are only ever added.
CREATE OR REPLACE FUNCTION "workflow"."refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "audit_log_append_only"
	BEFORE UPDATE OR DELETE OR TRUNCATE ON "workflow"."audit_log"
	FOR EACH STATEMENT EXECUTE FUNCTION "workflow"."refuse_change"();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "votes_append_only"
	BEFORE UPDATE OR DELETE OR TRUNCATE ON "workflow"."votes"
	FOR EACH STATEMENT EXECUTE FUNCTION "workflow"."refuse_change"();
