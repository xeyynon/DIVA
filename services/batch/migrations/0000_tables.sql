CREATE TABLE "batch"."batches" (
	"batch_id" uuid PRIMARY KEY NOT NULL,
	"centre_id" text NOT NULL,
	"district" text NOT NULL,
	"course_id" text NOT NULL,
	"rule_version_id" uuid NOT NULL,
	"status" text NOT NULL,
	"submission_version" integer DEFAULT 0 NOT NULL,
	"workflow_version" integer DEFAULT 0 NOT NULL,
	"last_reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "batch"."candidates" (
	"batch_id" uuid NOT NULL,
	"candidate_id" text NOT NULL,
	"position" integer NOT NULL,
	"full_name" text NOT NULL,
	"phone" text NOT NULL,
	"attendance_pct" double precision NOT NULL,
	"marks" double precision NOT NULL,
	"eligible" boolean NOT NULL,
	"reasons" jsonb NOT NULL,
	CONSTRAINT "candidates_pk" PRIMARY KEY("batch_id","candidate_id")
);
--> statement-breakpoint
CREATE TABLE "batch"."courses" (
	"course_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "batch"."rule_versions" (
	"rule_version_id" uuid PRIMARY KEY NOT NULL,
	"course_id" text NOT NULL,
	"version" integer NOT NULL,
	"min_attendance_pct" double precision NOT NULL,
	"min_marks" double precision NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rule_versions_course_version" UNIQUE("course_id","version")
);
--> statement-breakpoint
ALTER TABLE "batch"."batches" ADD CONSTRAINT "batches_course_id_courses_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "batch"."courses"("course_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch"."batches" ADD CONSTRAINT "batches_rule_version_id_rule_versions_rule_version_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "batch"."rule_versions"("rule_version_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch"."candidates" ADD CONSTRAINT "candidates_batch_id_batches_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "batch"."batches"("batch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch"."rule_versions" ADD CONSTRAINT "rule_versions_course_id_courses_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "batch"."courses"("course_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "batches_centre" ON "batch"."batches" USING btree ("centre_id");--> statement-breakpoint
CREATE INDEX "batches_district_status" ON "batch"."batches" USING btree ("district","status");