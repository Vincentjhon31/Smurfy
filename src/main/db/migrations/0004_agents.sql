CREATE TABLE `agent_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`from_conversation_id` text NOT NULL,
	`to_conversation_id` text NOT NULL,
	`title` text NOT NULL,
	`instructions` text NOT NULL,
	`state` text NOT NULL,
	`result` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`finished_at` integer,
	`delivered_at` integer,
	FOREIGN KEY (`from_conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_tasks_from_idx` ON `agent_tasks` (`from_conversation_id`);--> statement-breakpoint
CREATE INDEX `agent_tasks_to_idx` ON `agent_tasks` (`to_conversation_id`);--> statement-breakpoint
ALTER TABLE `conversations` ADD `copy_branch` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `copy_prefix` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `copy_base` text;