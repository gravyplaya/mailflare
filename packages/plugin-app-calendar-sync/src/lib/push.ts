import { eq } from "drizzle-orm";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { linkedCalendars } from "@mailflare/plugin-sdk/host/db/schema";
import { getService } from "@mailflare/plugin-sdk/host/lib/apps/registers";
import type { CalendarSyncChangedEvent, CalendarSyncConsumerV1, CalendarSyncServiceV1 } from "@mailflare/plugin-sdk";
import { composioProxy } from "./composio";
import { findLinkedCalendar, findSyncTarget } from "./links";
import { buildGoogleRecurrence, externalRef, GOOGLE_SOURCE } from "./sync";

const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";

/**
 * The `calendar-sync.v1` service: the Calendar app calls it after an event changed in Mailflare, and the change is
 * passed on to Google. Pushing is best-effort: a failure is recorded on the linked calendar and never blocks the
 * edit, and the next sync brings the two sides back in step.
 */
export const calendarSyncConsumer: CalendarSyncConsumerV1 = {
	async eventChanged(env, change) {
		const environment = env as CloudflareEnv;
		if (!environment.COMPOSIO_API_KEY) return;
		const { action, event } = change;
		if (action === "created") {
			await addNewEventToTarget(environment, event);
			return;
		}
		// Only an event that came from Google, or was added to it, has a Google copy to change.
		const parsed = parseExternalRef(event.externalRef);
		if (!parsed) return;
		const link = await findLinkedCalendar(environment, event.userId, parsed.connectedAccountId);
		if (!link) return;
		if (action === "deleted") await deleteOnGoogle(environment, link.id, parsed.eventId);
		else await updateOnGoogle(environment, link.id, parsed.eventId, event);
	},
};

/** An external reference is `google:{connectedAccountId}:{eventId}`. */
function parseExternalRef(ref: string | null): { connectedAccountId: string; eventId: string } | null {
	if (!ref?.startsWith("google:")) return null;
	const rest = ref.slice("google:".length);
	const separator = rest.indexOf(":");
	if (separator < 1) return null;
	const connectedAccountId = rest.slice(0, separator);
	const eventId = rest.slice(separator + 1);
	return connectedAccountId && eventId ? { connectedAccountId, eventId } : null;
}

function googleBody(event: CalendarSyncChangedEvent) {
	const recurrence = buildGoogleRecurrence(event.repeat, event.repeatDays, event.repeatUntil);
	const timeZone = event.timeZone || "UTC";
	return {
		summary: event.title,
		description: event.description,
		location: event.location,
		start: { dateTime: event.startsAt.toISOString(), timeZone },
		end: { dateTime: event.endsAt.toISOString(), timeZone },
		...(recurrence ? { recurrence } : {}),
	};
}

async function recordFailure(env: CloudflareEnv, linkId: string, error: unknown) {
	const message = error instanceof Error ? error.message : "Google push failed";
	await getDb(env).update(linkedCalendars).set({ lastError: message }).where(eq(linkedCalendars.id, linkId));
}

async function updateOnGoogle(env: CloudflareEnv, linkId: string, googleEventId: string, event: CalendarSyncChangedEvent) {
	const link = await getDb(env).select().from(linkedCalendars).where(eq(linkedCalendars.id, linkId)).limit(1).then((rows) => rows[0]);
	if (!link) return;
	try {
		await composioProxy(env, {
			connectedAccountId: link.connectedAccountId,
			method: "PATCH",
			endpoint: `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(link.calendarId)}/events/${encodeURIComponent(googleEventId)}`,
			body: googleBody(event),
		});
	} catch (error) {
		await recordFailure(env, linkId, error);
	}
}

async function deleteOnGoogle(env: CloudflareEnv, linkId: string, googleEventId: string) {
	const link = await getDb(env).select().from(linkedCalendars).where(eq(linkedCalendars.id, linkId)).limit(1).then((rows) => rows[0]);
	if (!link) return;
	try {
		await composioProxy(env, {
			connectedAccountId: link.connectedAccountId,
			method: "DELETE",
			endpoint: `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(link.calendarId)}/events/${encodeURIComponent(googleEventId)}`,
		});
	} catch (error) {
		await recordFailure(env, linkId, error);
	}
}

/** Adds an event made in Mailflare to the Google calendar the account chose for new events, then links the two. */
async function addNewEventToTarget(env: CloudflareEnv, event: CalendarSyncChangedEvent) {
	if (event.externalRef) return;
	const link = await findSyncTarget(env, event.userId);
	if (!link) return;
	const sync = await getService<CalendarSyncServiceV1>(env, "calendar.sync.v1");
	if (!sync) return;
	try {
		const created = await composioProxy<{ id?: string }>(env, {
			connectedAccountId: link.connectedAccountId,
			method: "POST",
			endpoint: `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(link.calendarId)}/events`,
			body: googleBody(event),
		});
		if (created.id) await sync.linkLocal(env, event.id, { externalRef: externalRef(link, created.id), source: GOOGLE_SOURCE, sourceLabel: link.calendarSummary ?? link.calendarId });
	} catch (error) {
		await recordFailure(env, link.id, error);
	}
}
