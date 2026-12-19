CREATE TABLE `workflow_connections` (
	`id` text NOT NULL,
	`workflow_id` text NOT NULL,
	`source` text NOT NULL,
	`target` text NOT NULL,
	PRIMARY KEY(`workflow_id`, `id`),
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow_definitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workflow_definitions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`project_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `workflow_nodes` (
	`id` text NOT NULL,
	`workflow_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`config` text NOT NULL,
	PRIMARY KEY(`workflow_id`, `id`),
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow_definitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workflow_run_steps` (
	`run_id` text NOT NULL,
	`step_id` text NOT NULL,
	`state` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`sent_back` integer DEFAULT 0 NOT NULL,
	`conversation_id` text,
	`output` text,
	`note` text,
	`feedback` text,
	`started_at` integer,
	`finished_at` integer,
	PRIMARY KEY(`run_id`, `step_id`),
	FOREIGN KEY (`run_id`) REFERENCES `workflow_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `workflow_run_steps_conversation_idx` ON `workflow_run_steps` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `workflow_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_id` text NOT NULL,
	`project_id` text,
	`input` text NOT NULL,
	`definition` text NOT NULL,
	`state` text NOT NULL,
	`error` text,
	`starts` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow_definitions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `workflow_runs_idx` ON `workflow_runs` (`workflow_id`,`created_at`);