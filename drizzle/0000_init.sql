CREATE TABLE "media_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"access_token_hash" text NOT NULL,
	"client_hash" text NOT NULL,
	"source_url" text NOT NULL,
	"normalized_url" text NOT NULL,
	"platform" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"stage" text,
	"media" jsonb,
	"selected_format" jsonb,
	"progress" jsonb,
	"error_code" text,
	"error_message" text,
	"error_detail" text,
	"file_name" text,
	"stored_path" text,
	"file_size" integer,
	"mime_type" text,
	"output_info" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"worker_id" text,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cleaned_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "platform_health_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"operation" text NOT NULL,
	"outcome" text NOT NULL,
	"error_code" text,
	"duration_ms" integer,
	"queue_delay_ms" integer,
	"extractor_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "media_jobs_status_idx" ON "media_jobs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "media_jobs_client_created_idx" ON "media_jobs" USING btree ("client_hash","created_at");--> statement-breakpoint
CREATE INDEX "media_jobs_expires_idx" ON "media_jobs" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "media_jobs_created_idx" ON "media_jobs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "platform_health_created_idx" ON "platform_health_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "platform_health_lookup_idx" ON "platform_health_events" USING btree ("platform","operation","outcome");