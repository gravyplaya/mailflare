import { eq } from "drizzle-orm";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { linkedCalendars } from "@mailflare/plugin-sdk/host/db/schema";
import { getService } from "@mailflare/plugin-sdk/host/lib/apps/registers";
import { normalizeCalendarRepeatDays } from "@mailflare/plugin-sdk/host/lib/calendar/recurrence";
import type { CalendarSyncEventValues, CalendarSyncServiceV1 } from "@mailflare/plugin-sdk";
import { ComposioError, composioProxy } from "./composio";

/**
 * Pulls events from the linked Google Calendars into Mailflare. Google is the source of truth for these events:
 * the sync writes them through Calendar's `calendar.sync.v1` service and never touches the calendar tables itself.
 */

const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
/** Sync window: 30 days back, 180 days forward. */
const SYNC_WINDOW_PAST_MS = 30 * 24 * 60 * 60_000;
const SYNC_WINDOW_FUTURE_MS = 180 * 24 * 60 * 60_000;
const SYNC_MAX_PAGES = 5;
export const GOOGLE_SOURCE = "google";

type GoogleEvent = {
	id: string;
	status?: string;
	summary?: string;
	description?: string;
	location?: string;
	iCalUID?: string;
	recurrence?: string[];
	start?: { date?: string; dateTime?: string; timeZone?: string };
	end?: { date?: string; dateTime?: string; timeZone?: string };
	attendees?: { email?: string }[];
	recurringEventId?: string;
};

export type GoogleCalendarSyncResult = {
	calendarId: string;
	imported: number;
	updated: number;
	removed: number;
	error?: string;
};

type CalendarLink = typeof linkedCalendars.$inferSelect;
type SyncOutcome = Omit<GoogleCalendarSyncResult, "calendarId" | "error">;

/**
 * Without a cursor, the sync lists the window 30 days back and 180 days forward. With one, it asks Google for the
 * changes since the last run; when Google has expired the cursor (HTTP 410) it lists the window again.
 *
 * Simple repeat rules map onto Mailflare's repeats. A rule Mailflare cannot hold (a count, an interval, a position
 * such as "the last Friday") is flattened into its single occurrences inside the window.
 */
export async function runGoogleCalendarSync(env: CloudflareEnv, only?: { connectedAccountId?: string }): Promise<GoogleCalendarSyncResult[]> {
	if (!env.COMPOSIO_API_KEY) return [];
	const sync = await getService<CalendarSyncServiceV1>(env, "calendar.sync.v1");
	if (!sync) return [];
	const db = getDb(env);
	const links = await db.select().from(linkedCalendars).where(only?.connectedAccountId ? eq(linkedCalendars.connectedAccountId, only.connectedAccountId) : undefined);
	const results: GoogleCalendarSyncResult[] = [];
	for (const link of links) {
		try {
			results.push({ calendarId: link.calendarId, ...(await syncLinkedCalendar(env, sync, link)) });
		} catch (error) {
			const message = error instanceof Error ? error.message : "Calendar sync failed";
			await db.update(linkedCalendars).set({ lastError: message }).where(eq(linkedCalendars.id, link.id));
			results.push({ calendarId: link.calendarId, imported: 0, updated: 0, removed: 0, error: message });
		}
	}
	return results;
}

async function syncLinkedCalendar(env: CloudflareEnv, sync: CalendarSyncServiceV1, link: CalendarLink): Promise<SyncOutcome> {
	const db = getDb(env);
	const now = Date.now();
	const window = { timeMin: new Date(now - SYNC_WINDOW_PAST_MS).toISOString(), timeMax: new Date(now + SYNC_WINDOW_FUTURE_MS).toISOString() };
	let outcome: SyncOutcome;
	let syncToken = link.syncToken;
	if (link.syncToken) {
		const incremental = await listEvents(env, link, { syncToken: link.syncToken });
		if (incremental.expired) {
			const full = await fullSync(env, sync, link);
			outcome = full.outcome;
			syncToken = full.syncToken;
		} else {
			outcome = await applyEventChanges(env, sync, link, incremental.items, undefined, window);
			syncToken = incremental.nextSyncToken ?? link.syncToken;
		}
	} else {
		const full = await fullSync(env, sync, link);
		outcome = full.outcome;
		syncToken = full.syncToken;
	}
	await db.update(linkedCalendars).set({ syncToken, lastSyncedAt: new Date(), lastError: null }).where(eq(linkedCalendars.id, link.id));
	return outcome;
}

/** Lists the whole window. Returns the outcome and the cursor Google ended on. */
async function fullSync(env: CloudflareEnv, sync: CalendarSyncServiceV1, link: CalendarLink): Promise<{ outcome: SyncOutcome; syncToken: string | null }> {
	const now = Date.now();
	const window = { timeMin: new Date(now - SYNC_WINDOW_PAST_MS).toISOString(), timeMax: new Date(now + SYNC_WINDOW_FUTURE_MS).toISOString() };
	const listing = await listAllEvents(env, link, window);
	const keptRefs = new Set<string>();
	const outcome = await applyEventChanges(env, sync, link, listing.items, keptRefs, window);
	const removed = await removeMissingEvents(env, sync, link, keptRefs, now);
	return { outcome: { ...outcome, removed: removed + outcome.removed }, syncToken: listing.nextSyncToken ?? link.syncToken };
}

async function listEvents(
	env: CloudflareEnv,
	link: CalendarLink,
	query: { syncToken?: string; timeMin?: string; timeMax?: string; pageToken?: string },
): Promise<{ items: GoogleEvent[]; nextSyncToken?: string; nextPageToken?: string; expired?: boolean }> {
	let data: { items?: GoogleEvent[]; nextSyncToken?: string; nextPageToken?: string };
	try {
		data = await composioProxy<{ items?: GoogleEvent[]; nextSyncToken?: string; nextPageToken?: string }>(env, {
			connectedAccountId: link.connectedAccountId,
			method: "GET",
			endpoint: `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(link.calendarId)}/events`,
			query: { syncToken: query.syncToken, timeMin: query.timeMin, timeMax: query.timeMax, maxResults: 250, pageToken: query.pageToken },
		});
	} catch (error) {
		if (error instanceof ComposioError && error.status === 410) return { items: [], expired: true };
		throw error;
	}
	return { items: data.items ?? [], nextSyncToken: data.nextSyncToken, nextPageToken: data.nextPageToken };
}

async function listAllEvents(env: CloudflareEnv, link: CalendarLink, query: { timeMin: string; timeMax: string }): Promise<{ items: GoogleEvent[]; nextSyncToken?: string }> {
	const items: GoogleEvent[] = [];
	let pageToken: string | undefined;
	let nextSyncToken: string | undefined;
	for (let page = 0; page < SYNC_MAX_PAGES; page += 1) {
		const outcome = await listEvents(env, link, { ...query, pageToken });
		items.push(...outcome.items);
		nextSyncToken = outcome.nextSyncToken ?? nextSyncToken;
		pageToken = outcome.nextPageToken;
		if (!pageToken) break;
	}
	return { items, nextSyncToken };
}

/** `google:{connectedAccountId}:{eventId}`: the reference of the Google copy of an event. */
export function externalRef(link: Pick<CalendarLink, "connectedAccountId">, eventId: string): string {
	return `google:${link.connectedAccountId}:${eventId}`;
}

async function applyEventChanges(
	env: CloudflareEnv,
	sync: CalendarSyncServiceV1,
	link: CalendarLink,
	events: GoogleEvent[],
	keptRefs?: Set<string>,
	window?: { timeMin: string; timeMax: string },
): Promise<SyncOutcome> {
	let imported = 0;
	let updated = 0;
	let removed = 0;
	for (const event of events) {
		const ref = externalRef(link, event.id);
		if (event.status === "cancelled") {
			removed += await applyCancellation(env, sync, link, event, ref);
			continue;
		}
		if (keptRefs) keptRefs.add(ref);
		if (event.recurrence?.length && !parseRecurrence(event.recurrence, parseGoogleTime(event.start) ?? new Date())) {
			// A rule Mailflare cannot hold: keep each occurrence inside the window as an event of its own.
			const instances = await listEventInstances(env, link, event.id, window);
			for (const instance of instances) {
				const instanceRef = externalRef(link, instance.id);
				if (instance.status === "cancelled") {
					if (await sync.removeExternal(env, instanceRef)) removed += 1;
					continue;
				}
				if (keptRefs) keptRefs.add(instanceRef);
				const instanceOutcome = await upsertGoogleEvent(env, sync, link, instance, instanceRef);
				if (instanceOutcome === "inserted") imported += 1;
				if (instanceOutcome === "updated") updated += 1;
			}
			continue;
		}
		const outcome = await upsertGoogleEvent(env, sync, link, event, ref);
		if (outcome === "inserted") imported += 1;
		if (outcome === "updated") updated += 1;
	}
	return { imported, updated, removed };
}

async function listEventInstances(env: CloudflareEnv, link: CalendarLink, eventId: string, window?: { timeMin: string; timeMax: string }): Promise<GoogleEvent[]> {
	const instances: GoogleEvent[] = [];
	let pageToken: string | undefined;
	for (let page = 0; page < SYNC_MAX_PAGES; page += 1) {
		const data = await composioProxy<{ items?: GoogleEvent[]; nextPageToken?: string }>(env, {
			connectedAccountId: link.connectedAccountId,
			method: "GET",
			endpoint: `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(link.calendarId)}/events/${encodeURIComponent(eventId)}/instances`,
			query: { timeMin: window?.timeMin, timeMax: window?.timeMax, maxResults: 250, pageToken },
		});
		instances.push(...(data.items ?? []));
		pageToken = data.nextPageToken;
		if (!pageToken) break;
	}
	return instances;
}

/**
 * A cancelled Google event either vanishes entirely, or it is one occurrence of a repeating series. The latter
 * becomes an excluded occurrence on the series instead of removing the whole series.
 */
async function applyCancellation(env: CloudflareEnv, sync: CalendarSyncServiceV1, link: CalendarLink, event: GoogleEvent, ref: string): Promise<number> {
	const occurrenceStart = event.recurringEventId ? parseInstanceStartTime(event.id) : null;
	if (!occurrenceStart) return (await sync.removeExternal(env, ref)) ? 1 : 0;
	const master = await sync.getExternal(env, externalRef(link, event.recurringEventId ?? event.id));
	if (!master) return 0;
	await sync.excludeOccurrence(env, master.id, occurrenceStart.getTime());
	return 0;
}

/** A cancelled occurrence's id ends in its start time: `{masterId}_{yyyymmddThhmmssZ}`. */
function parseInstanceStartTime(instanceId: string): Date | null {
	const separator = instanceId.lastIndexOf("_");
	if (separator < 1) return null;
	const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(instanceId.slice(separator + 1).replace(/Z$/, ""));
	if (!match) return null;
	const [, year, month, day, hour, minute, second] = match;
	const wall = new Date(0);
	wall.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
	wall.setUTCHours(Number(hour), Number(minute), Number(second), 0);
	return wall;
}

async function upsertGoogleEvent(env: CloudflareEnv, sync: CalendarSyncServiceV1, link: CalendarLink, event: GoogleEvent, ref: string): Promise<"inserted" | "updated" | "skipped"> {
	const values = mapGoogleEvent(link, event);
	if (!values) return "skipped";
	return sync.upsertExternal(env, { ...values, externalRef: ref });
}

function mapGoogleEvent(link: CalendarLink, event: GoogleEvent): Omit<CalendarSyncEventValues, "externalRef"> | null {
	if (event.status === "cancelled") return null;
	const start = parseGoogleTime(event.start);
	const end = parseGoogleTime(event.end);
	if (!start || !end || end.getTime() <= start.getTime()) return null;
	const attendees = (event.attendees ?? []).map((attendee) => (attendee.email ?? "").trim()).filter((email) => /^\S+@\S+\.\S+$/.test(email));
	const recurrence = parseRecurrence(event.recurrence ?? [], start) ?? { repeat: "none" as const, repeatDays: [], repeatAnchorDay: null, repeatUntil: null };
	return {
		userId: link.userId,
		source: GOOGLE_SOURCE,
		sourceLabel: link.calendarSummary ?? link.calendarId,
		icalUid: event.iCalUID ?? null,
		title: (event.summary ?? "").trim() || "(no title)",
		description: event.description ?? "",
		location: event.location ?? "",
		attendees: attendees.join(", "),
		repeat: recurrence.repeat,
		repeatDays: JSON.stringify(recurrence.repeatDays),
		repeatAnchorDay: recurrence.repeatAnchorDay,
		repeatUntil: recurrence.repeatUntil,
		timeZone: event.start?.timeZone ?? null,
		startsAt: start,
		endsAt: end,
	};
}

function parseGoogleTime(time: GoogleEvent["start"]): Date | null {
	if (!time) return null;
	if (time.dateTime) return new Date(time.dateTime);
	if (time.date) return new Date(`${time.date}T00:00:00Z`);
	return null;
}

type RecurrenceMapping = { repeat: "none" | "daily" | "weekly" | "monthly" | "weekdays"; repeatDays: number[]; repeatAnchorDay: number | null; repeatUntil: Date | null };

const BYDAY_TO_DAY: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Maps Google's rule onto Mailflare's repeat; null when Mailflare cannot hold it. */
function parseRecurrence(rules: string[], startsAt: Date): RecurrenceMapping | null {
	const mapping: RecurrenceMapping = { repeat: "none", repeatDays: [], repeatAnchorDay: null, repeatUntil: null };
	const rule = rules.map((entry) => entry.replace(/^RRULE:/i, "")).find(Boolean);
	if (!rule) return mapping;
	const parts = new Map(rule.split(";").filter(Boolean).map((part) => {
		const [key, value] = part.split("=");
		return [key.toUpperCase(), value ?? ""] as const;
	}));
	const until = parts.get("UNTIL");
	if (until) {
		const parsed = until.length === 8 ? new Date(`${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}T23:59:59Z`) : new Date(until);
		if (!Number.isNaN(parsed.getTime())) mapping.repeatUntil = parsed;
	}
	if (parts.has("COUNT") || parts.has("BYSETPOS") || parts.has("RDATE") || parts.has("EXRULE")) return null;
	if (Number(parts.get("INTERVAL") ?? 1) !== 1) return null;
	const freq = parts.get("FREQ") ?? "";
	if (freq === "DAILY") {
		mapping.repeat = "daily";
		return mapping;
	}
	if (freq === "WEEKLY") {
		const byDay = (parts.get("BYDAY") ?? "").split(",").filter(Boolean).map((day) => BYDAY_TO_DAY[day.toUpperCase()]).filter((day) => Number.isInteger(day));
		if (byDay.length === 0) {
			mapping.repeat = "weekly";
			return mapping;
		}
		const weekdaysOnly = byDay.length === 5 && new Set(byDay).size === 5 && byDay.every((day) => day >= 1 && day <= 5);
		mapping.repeat = weekdaysOnly ? "weekdays" : "weekly";
		mapping.repeatDays = normalizeCalendarRepeatDays(byDay);
		return mapping;
	}
	if (freq === "MONTHLY") {
		mapping.repeat = "monthly";
		mapping.repeatAnchorDay = startsAt.getUTCDate();
		return mapping;
	}
	return null;
}

/** Removes the local copies of events Google no longer lists inside the window. */
async function removeMissingEvents(env: CloudflareEnv, sync: CalendarSyncServiceV1, link: CalendarLink, keptRefs: Set<string>, now: number): Promise<number> {
	const prefix = `google:${link.connectedAccountId}:`;
	const rows = await sync.listExternal(env, link.userId, GOOGLE_SOURCE, new Date(now - SYNC_WINDOW_PAST_MS), new Date(now + SYNC_WINDOW_FUTURE_MS));
	let removed = 0;
	for (const row of rows) {
		const ref = row.externalRef;
		if (ref && ref.startsWith(prefix) && !keptRefs.has(ref) && (await sync.removeExternal(env, ref))) removed += 1;
	}
	return removed;
}

/** Builds Google's rule from Mailflare's repeat; null when there is none. */
export function buildGoogleRecurrence(repeat: string, repeatDays: string, repeatUntil: Date | null): string[] | null {
	const until = repeatUntil ? `;UNTIL=${repeatUntil.toISOString().slice(0, 10).replace(/-/g, "")}` : "";
	if (repeat === "daily") return [`RRULE:FREQ=DAILY${until}`];
	if (repeat === "weekly") return [`RRULE:FREQ=WEEKLY${until}`];
	if (repeat === "weekdays") {
		const days = normalizeCalendarRepeatDays(JSON.parse(repeatDays || "[]"));
		if (!days.length) return null;
		const byDay = Object.entries(BYDAY_TO_DAY).filter(([, day]) => days.includes(day)).map(([code]) => code).join(",");
		return [`RRULE:FREQ=WEEKLY;BYDAY=${byDay}${until}`];
	}
	if (repeat === "monthly") return [`RRULE:FREQ=MONTHLY${until}`];
	return null;
}
