-- Rule versions are never changed or removed: every stored decision points at the exact rules used.
CREATE OR REPLACE FUNCTION "batch"."refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "rule_versions_append_only"
	BEFORE UPDATE OR DELETE OR TRUNCATE ON "batch"."rule_versions"
	FOR EACH STATEMENT EXECUTE FUNCTION "batch"."refuse_change"();
