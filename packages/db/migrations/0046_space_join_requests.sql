CREATE TABLE "space_join_request" (
	"id" text PRIMARY KEY NOT NULL,
	"space_id" text NOT NULL,
	"user_id" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "space" ADD COLUMN "join_approvers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "space_join_request" ADD CONSTRAINT "space_join_request_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_join_request" ADD CONSTRAINT "space_join_request_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_join_request" ADD CONSTRAINT "space_join_request_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "space_join_request_space" ON "space_join_request" USING btree ("space_id","status");--> statement-breakpoint
CREATE INDEX "space_join_request_user" ON "space_join_request" USING btree ("user_id","space_id");--> statement-breakpoint
-- 已有空间：加入申请的审批人先设为现在的空间管理员
UPDATE "space" SET "join_approvers" = COALESCE((SELECT jsonb_agg("user_id" ORDER BY "user_id") FROM "space_member" WHERE "space_member"."space_id" = "space"."id" AND "space_member"."role" = 'admin'), '[]'::jsonb);
