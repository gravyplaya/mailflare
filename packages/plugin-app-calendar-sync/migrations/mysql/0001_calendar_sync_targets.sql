CREATE TABLE `calendar_sync_targets` (
	`user_id` varchar(191) NOT NULL,
	`linked_calendar_id` varchar(191) NOT NULL,
	`updated_at` bigint NOT NULL,
	CONSTRAINT `calendar_sync_targets_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
ALTER TABLE `calendar_sync_targets` ADD CONSTRAINT `calendar_sync_targets_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `calendar_sync_targets` ADD CONSTRAINT `calendar_sync_targets_linked_calendar_id_linked_calendars_id_fk` FOREIGN KEY (`linked_calendar_id`) REFERENCES `linked_calendars`(`id`) ON DELETE cascade ON UPDATE no action;
