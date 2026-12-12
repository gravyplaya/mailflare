import { NextResponse } from "next/server";
import { authorizeCalendarSync } from "../../../lib/auth";
import { disconnectLinkedCalendar } from "../../../lib/links";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

type CalendarSyncRouteParams = { params: Promise<{ id: string }> };

/** Removes the link to a Google calendar. The events already copied from it stay. */
async function deleteHandler(request: Request, { params }: CalendarSyncRouteParams) {
	const access = await authorizeCalendarSync(request, true);
	if (access.error || !access.user) return access.error!;
	const { id } = await params;
	if (!(await disconnectLinkedCalendar(access.env, access.user.id, id))) return NextResponse.json({ error: "Calendar link not found" }, { status: 404 });
	return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}

export const DELETE = appGate("app-calendar-sync", deleteHandler);
