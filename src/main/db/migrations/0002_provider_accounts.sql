CREATE TABLE `conversation_events` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`kind` text NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `conversation_events_idx` ON `conversation_events` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `provider_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`label` text NOT NULL,
	`kind` text NOT NULL,
	`profile_dir` text,
	`is_default` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'unknown' NOT NULL,
	`status_detail` text,
	`identity` text,
	`plan` text,
	`sign_in_ends_at` integer,
	`limited_until` integer,
	`usage` text DEFAULT '[]' NOT NULL,
	`usage_at` integer,
	`last_checked_at` integer,
	`last_used_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `provider_accounts_provider_idx` ON `provider_accounts` (`provider_id`);--> statement-breakpoint
ALTER TABLE `conversations` ADD `session_account_id` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `session_cwd` text;