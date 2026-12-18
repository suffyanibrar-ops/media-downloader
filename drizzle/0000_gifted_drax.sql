CREATE TABLE `health_probe` (
        `id` integer PRIMARY KEY NOT NULL,
        `checked_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `media_jobs` (
        `id` text PRIMARY KEY NOT NULL,
        `access_token_hash` text NOT NULL,
        `client_hash` text NOT NULL,
        `source_url` text NOT NULL,
        `normalized_url` text NOT NULL,
        `platform` text NOT NULL,
        `status` text DEFAULT 'queued' NOT NULL,
        `stage` text,
        `media` text,
        `selected_format` text,
        `progress` text,
        `error_code` text,
        `error_message` text,
        `error_detail` text,
        `file_name` text,
        `stored_path` text,
        `file_size` integer,
        `mime_type` text,
        `output_info` text,
        `attempts` integer DEFAULT 0 NOT NULL,
        `worker_id` text,
        `duration_ms` integer,
        `created_at` integer NOT NULL,
        `updated_at` integer NOT NULL,
        `started_at` integer,
        `completed_at` integer,
        `expires_at` integer,
        `cancelled_at` integer,
        `cleaned_at` integer
);
--> statement-breakpoint
CREATE INDEX `media_jobs_status_idx` ON `media_jobs` (`status`);--> statement-breakpoint
CREATE INDEX `media_jobs_client_created_idx` ON `media_jobs` (`client_hash`,`created_at`);--> statement-breakpoint
CREATE INDEX `media_jobs_expires_idx` ON `media_jobs` (`expires_at`);--> statement-breakpoint
CREATE INDEX `media_jobs_created_idx` ON `media_jobs` (`created_at`);--> statement-breakpoint
CREATE TABLE `platform_health_events` (
        `id` text PRIMARY KEY NOT NULL,
        `platform` text NOT NULL,
        `operation` text NOT NULL,
        `outcome` text NOT NULL,
        `error_code` text,
        `duration_ms` integer,
        `queue_delay_ms` integer,
        `extractor_version` text,
        `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `platform_health_created_idx` ON `platform_health_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `platform_health_lookup_idx` ON `platform_health_events` (`platform`,`operation`,`outcome`);