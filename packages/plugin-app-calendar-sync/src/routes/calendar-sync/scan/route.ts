import { NextResponse } from "next/server";
import { authorizeCalendarSync } from "../../../lib/auth";
import { isComposioConfigured } from "../../../lib/composio";
import { listLinkedCalendars, registerConnectedCalendars } from "../../../lib/links";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

/** Links the Google calendars the account connected since the last look. Google's consent page cannot call back. */
async function postHandler(request: Request) {
	const access = await authorizeCalendarSync(request, true);
	if (access.error || !access.user) return access.error!;
	if (!isComposioConfigured(access.env)) return NextResponse.json({ error: "Composio is not configured on this installation" }, { status: 400 });
	const outcome = await registerConnectedCalendars(access.env, access.user.id);
	if (!outcome.ok) return NextResponse.json({ error: outcome.error }, { status: outcome.status });
	return NextResponse.json({ registered: outcome.registered, calendars: await listLinkedCalendars(access.env, access.user.id) }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = appGate("app-calendar-sync", postHandler);
