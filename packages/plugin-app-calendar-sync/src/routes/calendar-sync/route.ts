import { NextResponse } from "next/server";
import { findSyncTarget, listLinkedCalendars, setSyncTarget } from "../../lib/links";
import { authorizeCalendarSync, readObject } from "../../lib/auth";
import { isComposioConfigured } from "../../lib/composio";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

const overview = async (env: CloudflareEnv, userId: string) => ({
	calendars: await listLinkedCalendars(env, userId),
	configured: isComposioConfigured(env),
	targetId: (await findSyncTarget(env, userId))?.id ?? null,
});

/** The account's linked calendars, whether Composio is set up, and where new events go. */
async function getHandler(request: Request) {
	const access = await authorizeCalendarSync(request, false);
	if (access.error || !access.user) return access.error!;
	return NextResponse.json(await overview(access.env, access.user.id), { headers: { "Cache-Control": "no-store" } });
}

/** Chooses the linked calendar that new Mailflare events are also added to; null for none. */
async function putHandler(request: Request) {
	const access = await authorizeCalendarSync(request, true);
	if (access.error || !access.user) return access.error!;
	const body = await readObject(request);
	const target = body?.linkedCalendarId;
	if (!body || (target !== null && typeof target !== "string")) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
	try {
		await setSyncTarget(access.env, access.user.id, target ?? null);
	} catch {
		return NextResponse.json({ error: "Calendar link not found" }, { status: 404 });
	}
	return NextResponse.json({ ok: true, ...(await overview(access.env, access.user.id)) }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = appGate("app-calendar-sync", getHandler);
export const PUT = appGate("app-calendar-sync", putHandler);
