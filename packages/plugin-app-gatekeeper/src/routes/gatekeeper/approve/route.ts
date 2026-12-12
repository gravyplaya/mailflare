import { NextResponse } from "next/server";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { authorizeGatekeeper, readObject } from "../../../lib/auth";
import { approveSender, listItems } from "../../../lib/store";
import { addressOf } from "../../../lib/rules";

type ApproveInput = { email: string };

/** Approves a sender: their mail leaves the list and no longer lands on it. */
async function postHandler(request: Request) {
	const access = await authorizeGatekeeper(request, true);
	if (access.error || !access.user) return access.error!;
	const body = await readObject(request) as ApproveInput | null;
	const email = typeof body?.email === "string" ? addressOf(body.email) : "";
	if (!/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: "A sender address is required" }, { status: 400 });
	await approveSender(access.env, access.user.id, email);
	return NextResponse.json({ ok: true, items: await listItems(access.env, access.user.id) }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = appGate("app-gatekeeper", postHandler);
