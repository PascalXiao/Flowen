CREATE TABLE "infra"."org_sync" (
	"id" text PRIMARY KEY NOT NULL,
	"auto_sync" boolean DEFAULT false NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_run_by" text,
	"last_source" text,
	"last_result" jsonb
);
--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_external_id_unique" UNIQUE("external_id");