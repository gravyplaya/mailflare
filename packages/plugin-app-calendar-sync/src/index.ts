import { definePlugin } from "@mailflare/plugin-sdk";

/**
 * Google Calendar sync. It keeps the Google Calendars an account linked in step with this calendar: every few
 * minutes it copies changes from Google, and an event made or changed in Mailflare is passed on to Google.
 * The connections live in the installation's Composio project, so it does nothing until `COMPOSIO_API_KEY` is set.
 * It reaches the calendar only through Calendar's `calendar.sync.v1` service, so it is off whenever Calendar is.
 *
 * Like the other apps, nothing this file loads reaches the Workers runtime: each piece is loaded when it first runs,
 * and the request handlers live in `./routes.ts`.
 */
export default definePlugin({
	id: "app-calendar-sync",
	version: "1.0.0",
	mailflare: ">=0.6.0",
	name: "Google Calendar sync",
	description: "Keep linked Google Calendars in step with this calendar.",
	capabilities: ["tables", "env"],
	tables: ["linked_calendars", "calendar_sync_targets"],
	env: ["COMPOSIO_API_KEY", "COMPOSIO_BASE_URL"],
	registers: {
		// What Calendar tells about an event changed in Mailflare.
		services: {
			"calendar-sync.v1": {
				eventChanged: (env, change) => import("./lib/push").then((module) => module.calendarSyncConsumer.eventChanged(env, change)),
			},
		},
		"app.jobs": [
			{ id: "google-calendar-sync", name: "Google Calendar sync", schedule: "frequent", run: async ({ env }) => (await import("./lib/sync")).runGoogleCalendarSync(env as CloudflareEnv) },
		],
		"account.events": [
			{
				id: "calendar-sync-transfer",
				event: "user.transferred",
				handler: async ({ env, userId, toUserId }) => {
					if (toUserId) await (await import("./lib/links")).transferLinkedCalendars(env as CloudflareEnv, userId, toUserId);
				},
			},
		],
	},
});
