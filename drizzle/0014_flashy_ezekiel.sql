CREATE TABLE "page_view_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"path" varchar(255) NOT NULL,
	"view_date" date NOT NULL,
	"views" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_view_daily_path_view_date_unique" UNIQUE("path","view_date")
);
--> statement-breakpoint
DROP INDEX "notifications_user_id_read_at_created_at_idx";--> statement-breakpoint
CREATE INDEX "page_view_daily_view_date_idx" ON "page_view_daily" USING btree ("view_date");--> statement-breakpoint
CREATE INDEX "page_view_daily_path_idx" ON "page_view_daily" USING btree ("path");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_id_revoked_at_idx" ON "push_subscriptions" USING btree ("user_id","revoked_at");--> statement-breakpoint
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications" USING btree ("user_id","read_at","created_at" DESC NULLS LAST);