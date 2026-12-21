CREATE TABLE `client_request_events` (
	`id` text PRIMARY KEY NOT NULL,
	`client_hash` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `client_request_events_client_created_idx` ON `client_request_events` (`client_hash`,`created_at`);--> statement-breakpoint
CREATE INDEX `client_request_events_created_idx` ON `client_request_events` (`created_at`);--> statement-breakpoint
ALTER TABLE `media_jobs` ADD `download_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `media_jobs` ADD `next_attempt_at` integer;--> statement-breakpoint
CREATE INDEX `media_jobs_claim_idx` ON `media_jobs` (`status`,`next_attempt_at`,`created_at`);--> statement-breakpoint
ALTER TABLE `platform_health_events` ADD `engine_version` text;