CREATE TABLE "workflow"."audit_log" (
	"entry_id" bigserial PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"submission_version" integer NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"stage" text NOT NULL,
	"reason" text,
	"rule_version_id" text NOT NULL,
	"rule_version" integer NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow"."batches" (
	"batch_id" text PRIMARY KEY NOT NULL,
	"centre_id" text NOT NULL,
	"district" text NOT NULL,
	"course_id" text NOT NULL,
	"course_name" text NOT NULL,
	"rule_version_id" text NOT NULL,
	"rule_version" integer NOT NULL,
	"candidate_count" integer NOT NULL,
	"eligible_count" integer NOT NULL,
	"status" text NOT NULL,
	"submission_version" integer NOT NULL,
	"event_version" integer DEFAULT 0 NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow"."votes" (
	"batch_id" text NOT NULL,
	"submission_version" integer NOT NULL,
	"stage" text NOT NULL,
	"officer_id" text NOT NULL,
	"action" text NOT NULL,
	"voted_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "votes_one_per_officer" UNIQUE("batch_id","submission_version","stage","officer_id")
);
--> statement-breakpoint
ALTER TABLE "workflow"."votes" ADD CONSTRAINT "votes_batch_id_batches_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "workflow"."batches"("batch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_batch" ON "workflow"."audit_log" USING btree ("batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_log_one_submission" ON "workflow"."audit_log" USING btree ("batch_id","submission_version") WHERE action = 'submit';--> statement-breakpoint
CREATE INDEX "batches_district_status" ON "workflow"."batches" USING btree ("district","status");--> statement-breakpoint
CREATE INDEX "batches_status" ON "workflow"."batches" USING btree ("status");