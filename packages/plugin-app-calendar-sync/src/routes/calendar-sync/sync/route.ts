import { NextResponse } from "next/server";
import { authorizeCalendarSync, readObject } from "../../../lib/auth";
import { findLinkedCalendarById } from "../../../lib/links";
import { runGoogleCalendarSync } from "../../../lib/sync";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

/** Runs a sync now for one of the account's linked calendars. */
async function postHandler(request: Request) {
	const access = await authorizeCalendarSync(request, true);
	if (access.error || !access.user) return access.error!;
	const body = await readObject(request);
	const id = typeof body?.id === "string" ? body.id.trim() : "";
	if (!id) return NextResponse.json({ error: "Calendar link id is required" }, { status: 400 });
	const link = await findLinkedCalendarById(access.env, access.user.id, id);
	if (!link) return NextResponse.json({ error: "Calendar link not found" }, { status: 404 });
	const result = (await runGoogleCalendarSync(access.env, { connectedAccountId: link.connectedAccountId }))[0];
	if (!result) return NextResponse.json({ error: "Sync did not run" }, { status: 500 });
	if (result.error) return NextResponse.json({ error: result.error }, { status: 502 });
	return NextResponse.json({ ok: true, imported: result.imported, updated: result.updated, removed: result.removed }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = appGate("app-calendar-sync", postHandler);
