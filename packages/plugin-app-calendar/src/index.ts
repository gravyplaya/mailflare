import { definePlugin, type CalendarServiceV1, type CalendarSyncServiceV1 } from "@mailflare/plugin-sdk";


/**
 * The Calendar app. Its handlers and screens live in this package (`./routes`, `./pages`); what it does when the system fires an
 * event or a timer is registered here. The system calls these only while the app is built, on and has what it requires.
 */
export default definePlugin({
	id: "app-calendar",
	version: "1.0.0",
	mailflare: ">=0.5.0",
	name: "Calendar",
	description: "Calendar, invitations, feeds and reminders.",
	capabilities: [],
	registers: {
		tools: async () => (await import("./tools")).calendarTools,
		"dav.areas": [{ area: "calendars", load: async () => (await import("./dav/area")).default }],
		// What other apps (Booking) may ask of Calendar.
		services: {
			"calendar.v1": {
				busyChecker: async (env, hostIds, from, to) => (await import("./system/lib/calendar/booking-service")).hostBusyChecker(env as CloudflareEnv, hostIds, from, to),
				bookEvents: async (env, event, guest, startsAt, endsAt) => (await import("./system/lib/calendar/booking-service")).createBookedCalendarEvents(env as CloudflareEnv, event, guest.name, guest.email, startsAt, endsAt, guest.otherEmails ?? [], guest.notes ?? ""),
				cancelBookedEvents: async (env, event, guest, startsAt, endsAt) => (await import("./system/lib/calendar/booking-service")).cancelBookedCalendarEvents(env as CloudflareEnv, event, guest.name, startsAt, endsAt),
			} satisfies CalendarServiceV1,
			// What a sync plugin (a linked Google Calendar) uses to mirror that calendar's events here.
			"calendar.sync.v1": {
				upsertExternal: async (env, event) => (await import("./system/lib/calendar/sync-service")).upsertExternalEvent(env as CloudflareEnv, event),
				getExternal: async (env, externalRef) => (await import("./system/lib/calendar/sync-service")).getExternalEvent(env as CloudflareEnv, externalRef),
				removeExternal: async (env, externalRef) => (await import("./system/lib/calendar/sync-service")).removeExternalEvent(env as CloudflareEnv, externalRef),
				listExternal: async (env, userId, source, from, to) => (await import("./system/lib/calendar/sync-service")).listExternalEvents(env as CloudflareEnv, userId, source, from, to),
				excludeOccurrence: async (env, eventId, occurrenceMs) => (await import("./system/lib/calendar/sync-service")).excludeExternalOccurrence(env as CloudflareEnv, eventId, occurrenceMs),
				linkLocal: async (env, eventId, link) => (await import("./system/lib/calendar/sync-service")).linkLocalEvent(env as CloudflareEnv, eventId, link),
			} satisfies CalendarSyncServiceV1,
		},
		"app.jobs": [
			{ id: "calendar-reminders", name: "Calendar reminders", schedule: "frequent", run: async ({ env, now }) => (await import("./system/lib/calendar/reminders")).runCalendarReminders(env as CloudflareEnv, now) },
		],
		"account.events": [
			{ id: "calendar-transfer", event: "user.transferred", handler: async ({ env, userId, toUserId }) => (await import("@mailflare/plugin-sdk/host/lib/accounts/app-cleanup")).transferCalendarData(env as CloudflareEnv, userId, toUserId!) },
		],
	},
});
