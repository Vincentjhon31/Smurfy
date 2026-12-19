ALTER TABLE `conversations` ADD `resume_at` integer;--> statement-breakpoint
ALTER TABLE `provider_accounts` ADD `auto_switch` integer DEFAULT false NOT NULL;