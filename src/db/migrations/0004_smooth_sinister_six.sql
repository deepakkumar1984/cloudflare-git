CREATE TABLE `app_rate_limit` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`count` integer NOT NULL,
	`last_request` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `app_rate_limit_key_unique` ON `app_rate_limit` (`key`);--> statement-breakpoint
CREATE INDEX `app_rate_limit_expires_idx` ON `app_rate_limit` (`expires_at`);