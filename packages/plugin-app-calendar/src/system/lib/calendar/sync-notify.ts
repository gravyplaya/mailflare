import { getService } from "@mailflare/plugin-sdk/host/lib/apps/registers";
import type { CalendarSyncConsumerV1 } from "@mailflare/plugin-sdk";
import { changedEvent } from "./sync-service";

/**
 * Tells the sync plugin, when the build has one, that the user changed an event in Mailflare, so it can pass the
 * change on to the external calendar the event came from. A failing or missing plugin never blocks the edit.
 */
export async function notifyCalendarSync(env: CloudflareEnv, change: { action: "created" | "updated" | "deleted"; event: ReturnType<typeof changedEvent> }): Promise<void> {
	const consumer = await getService<CalendarSyncConsumerV1>(env, "calendar-sync.v1");
	if (!consumer) return;
	await consumer.eventChanged(env, change).catch((error) => console.error("Calendar sync could not pass on a change", error));
}
