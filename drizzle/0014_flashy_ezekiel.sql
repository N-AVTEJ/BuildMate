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
CREATE INDEX "page_view_daily_view_date_idx" ON "page_view_daily" USING btree ("view_date");--> statement-breakpoint
CREATE INDEX "page_view_daily_path_idx" ON "page_view_daily" USING btree ("path");