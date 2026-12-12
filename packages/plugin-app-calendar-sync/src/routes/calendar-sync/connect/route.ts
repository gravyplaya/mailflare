import { NextResponse } from "next/server";
import { authorizeCalendarSync } from "../../../lib/auth";
import { isComposioConfigured } from "../../../lib/composio";
import { createGoogleCalendarConnectLink } from "../../../lib/links";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

/** Starts Google's consent page for a new Google account; the answer says where to send the account. */
async function postHandler(request: Request) {
	const access = await authorizeCalendarSync(request, true);
	if (access.error) return access.error;
	if (!isComposioConfigured(access.env)) return NextResponse.json({ error: "Composio is not configured on this installation" }, { status: 400 });
	const link = await createGoogleCalendarConnectLink(access.env);
	if (!link.ok) return NextResponse.json({ error: link.error }, { status: link.status });
	return NextResponse.json({ redirectUrl: link.redirectUrl, connectedAccountId: link.connectedAccountId }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = appGate("app-calendar-sync", postHandler);
