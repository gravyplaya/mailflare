-- This fork's Gatekeeper plugin (packages/plugin-app-gatekeeper) owns these tables. A core migration creates them, as
-- for the apps Mailflare ships, so that switching the plugin on only records its baseline. The last statement carries
-- over the senders the fork's earlier Gatekeeper stored on contacts.
CREATE TABLE `gatekeeper_senders` (
	`user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
	`email` text NOT NULL,
	`approved_at` integer NOT NULL,
	PRIMARY KEY (`user_id`, `email`)
);
--> statement-breakpoint
CREATE TABLE `gatekeeper_items` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
	`mailbox_id` text,
	`message_id` text NOT NULL,
	`sender_email` text NOT NULL,
	`sender` text NOT NULL,
	`subject` text NOT NULL,
	`received_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `gatekeeper_items_user_received_idx` ON `gatekeeper_items` (`user_id`, `received_at`);
--> statement-breakpoint
CREATE TABLE `gatekeeper_settings` (
	`user_id` text PRIMARY KEY NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
	`first_time` integer NOT NULL DEFAULT 1,
	`unapproved` integer NOT NULL DEFAULT 1
);
--> statement-breakpoint
INSERT INTO `gatekeeper_senders` (`user_id`, `email`, `approved_at`)
SELECT DISTINCT `user_id`, `email`, 0 FROM `contacts` WHERE `approved` IS TRUE OR `priority` IS TRUE
ON CONFLICT (`user_id`, `email`) DO NOTHING;
