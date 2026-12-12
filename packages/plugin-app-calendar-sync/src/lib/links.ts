import { desc, eq } from "drizzle-orm";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { calendarSyncTargets, linkedCalendars } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { composioRequest } from "./composio";

/** A linked calendar as the account's page shows it. */
export type LinkedCalendarSummary = {
	id: string;
	label: string | null;
	lastSyncedAt: string | null;
	lastError: string | null;
};

type ComposioConnectedAccount = { id?: string; status?: string };
type GoogleCalendarInfo = { id?: string; summary?: string; timeZone?: string };

/** The linked calendars of one account, newest first. */
export async function listLinkedCalendars(env: CloudflareEnv, userId: string): Promise<LinkedCalendarSummary[]> {
	const rows = await getDb(env)
		.select({ id: linkedCalendars.id, label: linkedCalendars.calendarSummary, lastSyncedAt: linkedCalendars.lastSyncedAt, lastError: linkedCalendars.lastError })
		.from(linkedCalendars).where(eq(linkedCalendars.userId, userId)).orderBy(desc(linkedCalendars.createdAt));
	return rows.map((row) => ({ ...row, lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null }));
}

export async function findLinkedCalendar(env: CloudflareEnv, userId: string, connectedAccountId: string) {
	const [link] = await getDb(env).select().from(linkedCalendars)
		.where(eq(linkedCalendars.connectedAccountId, connectedAccountId)).limit(1);
	return link && link.userId === userId ? link : null;
}

export async function findLinkedCalendarById(env: CloudflareEnv, userId: string, id: string) {
	const [link] = await getDb(env).select().from(linkedCalendars).where(eq(linkedCalendars.id, id)).limit(1);
	return link && link.userId === userId ? link : null;
}

/** Finds the managed Google Calendar connection type of this Composio project, creating it on first use. */
async function findGoogleCalendarAuthConfig(env: CloudflareEnv): Promise<{ ok: true; id: string } | { ok: false; status: number; error: string }> {
	const apiKey = env.COMPOSIO_API_KEY;
	if (!apiKey) return { ok: false, status: 400, error: "Composio is not configured" };
	try {
		const base = (env.COMPOSIO_BASE_URL?.trim() || "https://backend.composio.dev").replace(/\/+$/, "");
		const response = await fetch(`${base}/api/v3/auth_configs?toolkit_slugs=googlecalendar&limit=1`, { headers: { "x-api-key": apiKey } });
		const payload = (await response.json().catch(() => null)) as { items?: { id?: string }[] } | null;
		const existing = payload?.items?.[0]?.id;
		if (existing) return { ok: true, id: existing };
	} catch {
		return { ok: false, status: 502, error: "Unable to reach Composio" };
	}
	const created = await composioRequest<{ auth_config?: { id?: string } }>(env, "/api/v3/auth_configs", {
		method: "POST",
		body: { toolkit: { slug: "googlecalendar" }, authScheme: "OAUTH2", useComposioManagedAuth: true, name: "Mailflare Calendar" },
	});
	if (!created.ok) return created;
	if (!created.data.auth_config?.id) return { ok: false, status: 502, error: "Composio did not return an auth config" };
	return { ok: true, id: created.data.auth_config.id };
}

/** Starts Google's consent page for a new connection and returns where to send the account. */
export async function createGoogleCalendarConnectLink(env: CloudflareEnv): Promise<{ ok: true; redirectUrl: string; connectedAccountId: string } | { ok: false; status: number; error: string }> {
	const authConfig = await findGoogleCalendarAuthConfig(env);
	if (!authConfig.ok) return authConfig;
	const linked = await composioRequest<{ redirect_url?: string; connected_account_id?: string }>(env, "/api/v3/connected_accounts/link", {
		method: "POST",
		body: { auth_config_id: authConfig.id, user_id: "mailflare-admin" },
	});
	if (!linked.ok) return linked;
	if (!linked.data.redirect_url) return { ok: false, status: 502, error: "Composio did not return a connect link" };
	return { ok: true, redirectUrl: linked.data.redirect_url, connectedAccountId: linked.data.connected_account_id ?? "" };
}

/** The active Google Calendar connections of this installation's Composio project, each with its primary calendar's name. */
async function listGoogleCalendarConnections(env: CloudflareEnv): Promise<{ ok: true; data: { connectedAccountId: string; label: string | null }[] } | { ok: false; status: number; error: string }> {
	const listed = await composioRequest<{ items?: ComposioConnectedAccount[] }>(env, "/api/v3/connected_accounts?toolkit_slugs=googlecalendar&limit=20");
	if (!listed.ok) return listed;
	const active = (listed.data.items ?? []).filter((item): item is ComposioConnectedAccount & { id: string } => Boolean(item.id)).filter((item) => !item.status || item.status === "ACTIVE");
	const connections = await Promise.all(active.map(async (item) => {
		const calendar = await composioRequest<GoogleCalendarInfo>(env, "/api/v3.1/tools/execute/proxy", {
			method: "POST",
			body: { connected_account_id: item.id, endpoint: "https://www.googleapis.com/calendar/v3/calendars/primary", method: "GET", parameters: [] },
		});
		const info = calendar.ok ? calendar.data : null;
		return { connectedAccountId: item.id, label: info?.summary ?? info?.id ?? null };
	}));
	return { ok: true, data: connections };
}

/** Links one active Google Calendar connection to the account, unless it is linked already. */
async function registerLinkedCalendar(env: CloudflareEnv, userId: string, connectedAccountId: string, label: string | null): Promise<boolean> {
	const db = getDb(env);
	const existing = await findLinkedCalendar(env, userId, connectedAccountId);
	if (existing) return false;
	await db.insert(linkedCalendars).values({ id: newId("lcal"), userId, connectedAccountId, calendarId: "primary", calendarSummary: label });
	return true;
}

/**
 * Links every Google Calendar connection of this installation's Composio project that this account does not have
 * yet. Called after the account agreed on Google's consent page, which cannot call back into Mailflare.
 */
export async function registerConnectedCalendars(env: CloudflareEnv, userId: string): Promise<{ ok: true; registered: number } | { ok: false; status: number; error: string }> {
	const connections = await listGoogleCalendarConnections(env);
	if (!connections.ok) return connections;
	let registered = 0;
	for (const connection of connections.data) {
		if (await registerLinkedCalendar(env, userId, connection.connectedAccountId, connection.label)) registered += 1;
	}
	return { ok: true, registered };
}

/** Removes the link. The events already copied from the calendar stay; they are no longer kept up to date. */
export async function disconnectLinkedCalendar(env: CloudflareEnv, userId: string, id: string): Promise<boolean> {
	const link = await findLinkedCalendarById(env, userId, id);
	if (!link) return false;
	const db = getDb(env);
	await db.delete(calendarSyncTargets).where(eq(calendarSyncTargets.linkedCalendarId, link.id));
	await db.delete(linkedCalendars).where(eq(linkedCalendars.id, link.id));
	return true;
}

/** The linked calendar new Mailflare events are also added to, or null. */
export async function findSyncTarget(env: CloudflareEnv, userId: string) {
	const [target] = await getDb(env).select().from(calendarSyncTargets).where(eq(calendarSyncTargets.userId, userId)).limit(1);
	if (!target) return null;
	return (await findLinkedCalendarById(env, userId, target.linkedCalendarId)) ?? null;
}

export async function setSyncTarget(env: CloudflareEnv, userId: string, linkedCalendarId: string | null): Promise<void> {
	const db = getDb(env);
	if (!linkedCalendarId) {
		await db.delete(calendarSyncTargets).where(eq(calendarSyncTargets.userId, userId));
		return;
	}
	const link = await findLinkedCalendarById(env, userId, linkedCalendarId);
	if (!link) throw new Error("Calendar link not found");
	await db.insert(calendarSyncTargets).values({ userId, linkedCalendarId: link.id, updatedAt: new Date() })
		.onConflictDoUpdate({ target: calendarSyncTargets.userId, set: { linkedCalendarId: link.id, updatedAt: new Date() } });
}

/** Moves another account's links to this one, when an administrator hands over an account's data. */
export async function transferLinkedCalendars(env: CloudflareEnv, fromUserId: string, toUserId: string): Promise<void> {
	const db = getDb(env);
	await db.delete(calendarSyncTargets).where(eq(calendarSyncTargets.userId, toUserId));
	await db.update(linkedCalendars).set({ userId: toUserId }).where(eq(linkedCalendars.userId, fromUserId));
}
