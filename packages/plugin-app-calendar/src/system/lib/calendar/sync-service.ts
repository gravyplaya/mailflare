import { and, eq, gte, isNull, lte } from "drizzle-orm";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { calendarEvents } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { parseExcludedOccurrences } from "@mailflare/plugin-sdk/host/lib/calendar/recurrence";
import type { CalendarSyncChangedEvent, CalendarSyncEventValues, CalendarSyncStoredEvent } from "@mailflare/plugin-sdk";
import { deleteSeriesRows } from "./series-rows";

/**
 * The `calendar.sync.v1` service: what a sync plugin may write on the events an external calendar owns. The web
 * editor, DAV, invitations and tools never go through here; they change Mailflare's own events.
 */

type Link = Pick<CalendarSyncEventValues, "externalRef" | "source" | "sourceLabel" | "icalUid">;

/** Inserts the external event, or updates the local copy. The external calendar wins on content and times. */
export async function upsertExternalEvent(env: CloudflareEnv, event: CalendarSyncEventValues): Promise<"inserted" | "updated"> {
	const db = getDb(env);
	const link: Link = { externalRef: event.externalRef, source: event.source, sourceLabel: event.sourceLabel, icalUid: event.icalUid };
	const [existing] = await db.select({ id: calendarEvents.id }).from(calendarEvents).where(eq(calendarEvents.externalRef, event.externalRef)).limit(1);
	if (existing) {
		// The colour stays what the user chose here.
		await db.update(calendarEvents).set({
			title: event.title,
			description: event.description,
			location: event.location,
			attendees: event.attendees,
			repeat: event.repeat,
			repeatDays: event.repeatDays,
			repeatAnchorDay: event.repeatAnchorDay,
			repeatUntil: event.repeatUntil,
			timeZone: event.timeZone,
			startsAt: event.startsAt,
			endsAt: event.endsAt,
			...link,
			updatedAt: new Date(),
		}).where(eq(calendarEvents.id, existing.id));
		return "updated";
	}
	// The same real-world meeting may already be here as an accepted invitation: one event, now with its external copy.
	if (event.icalUid) {
		const [twin] = await db.select({ id: calendarEvents.id }).from(calendarEvents)
			.where(and(eq(calendarEvents.userId, event.userId), eq(calendarEvents.icalUid, event.icalUid), isNull(calendarEvents.externalRef))).limit(1);
		if (twin) {
			await db.update(calendarEvents).set({ ...link, updatedAt: new Date() }).where(eq(calendarEvents.id, twin.id));
			return "updated";
		}
	}
	await db.insert(calendarEvents).values({
		id: newId("evt"),
		mailboxId: null,
		color: "blue",
		excludedOccurrences: "[]",
		...event,
	});
	return "inserted";
}

/** One external event's local copy, or null when there is none. */
export async function getExternalEvent(env: CloudflareEnv, externalRef: string): Promise<CalendarSyncStoredEvent | null> {
	const [row] = await getDb(env)
		.select({ id: calendarEvents.id, externalRef: calendarEvents.externalRef, repeat: calendarEvents.repeat, startsAt: calendarEvents.startsAt, excludedOccurrences: calendarEvents.excludedOccurrences })
		.from(calendarEvents).where(eq(calendarEvents.externalRef, externalRef)).limit(1);
	return row ?? null;
}

/** Removes the local copy of an external event together with its moved occurrences. */
export async function removeExternalEvent(env: CloudflareEnv, externalRef: string): Promise<boolean> {
	const db = getDb(env);
	const [row] = await db.select({ id: calendarEvents.id, userId: calendarEvents.userId }).from(calendarEvents).where(eq(calendarEvents.externalRef, externalRef)).limit(1);
	if (!row) return false;
	await deleteSeriesRows(db, row.userId, row.id);
	return true;
}

/** The local copies of one external calendar's events that start in [from, to]. */
export async function listExternalEvents(env: CloudflareEnv, userId: string, source: string, from: Date, to: Date): Promise<CalendarSyncStoredEvent[]> {
	return getDb(env)
		.select({ id: calendarEvents.id, externalRef: calendarEvents.externalRef, repeat: calendarEvents.repeat, startsAt: calendarEvents.startsAt, excludedOccurrences: calendarEvents.excludedOccurrences })
		.from(calendarEvents)
		.where(and(eq(calendarEvents.userId, userId), eq(calendarEvents.source, source), gte(calendarEvents.startsAt, from), lte(calendarEvents.startsAt, to)));
}

/** Drops one occurrence of a repeating external event without ending the series. */
export async function excludeExternalOccurrence(env: CloudflareEnv, eventId: string, occurrenceMs: number): Promise<void> {
	const db = getDb(env);
	const [row] = await db.select({ excludedOccurrences: calendarEvents.excludedOccurrences }).from(calendarEvents).where(eq(calendarEvents.id, eventId)).limit(1);
	if (!row) return;
	const excluded = parseExcludedOccurrences(row.excludedOccurrences);
	if (excluded.includes(occurrenceMs)) return;
	await db.update(calendarEvents).set({ excludedOccurrences: JSON.stringify([...excluded, occurrenceMs]), updatedAt: new Date() }).where(eq(calendarEvents.id, eventId));
}

/** Marks an event made in Mailflare as having an external copy. */
export async function linkLocalEvent(env: CloudflareEnv, eventId: string, link: { externalRef: string; source: string; sourceLabel: string | null }): Promise<void> {
	await getDb(env).update(calendarEvents).set({ ...link, updatedAt: new Date() }).where(eq(calendarEvents.id, eventId));
}

type SyncEventRow = Pick<typeof calendarEvents.$inferSelect, "id" | "userId" | "title" | "description" | "location" | "startsAt" | "endsAt" | "repeat" | "repeatDays" | "repeatUntil" | "timeZone"> & { externalRef?: string | null };

/** The fields of a stored event a sync provider needs to pass a change on. */
export function changedEvent(event: SyncEventRow): CalendarSyncChangedEvent {
	return {
		id: event.id,
		userId: event.userId,
		externalRef: event.externalRef ?? null,
		title: event.title,
		description: event.description,
		location: event.location,
		startsAt: event.startsAt,
		endsAt: event.endsAt,
		repeat: event.repeat,
		repeatDays: event.repeatDays,
		repeatUntil: event.repeatUntil,
		timeZone: event.timeZone,
	};
}
