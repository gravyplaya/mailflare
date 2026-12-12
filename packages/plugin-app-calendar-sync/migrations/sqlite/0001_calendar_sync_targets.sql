CREATE TABLE `calendar_sync_targets` (
	`user_id` text PRIMARY KEY NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
	`linked_calendar_id` text NOT NULL REFERENCES `linked_calendars`(`id`) ON DELETE cascade,
	`updated_at` integer NOT NULL
)
