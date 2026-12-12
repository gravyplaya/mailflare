import { NextResponse } from "next/server";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { authorizeGatekeeper, readObject } from "../../lib/auth";
import { listItems, rulesOf, saveRules } from "../../lib/store";

const overview = async (env: CloudflareEnv, userId: string) => ({ items: await listItems(env, userId), rules: await rulesOf(env, userId) });
const answer = (body: unknown) => NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });

/** The account's list and the rules it uses. */
async function getHandler(request: Request) {
	const access = await authorizeGatekeeper(request, false);
	if (access.error || !access.user) return access.error!;
	return answer(await overview(access.env, access.user.id));
}

/** Changes which mail lands on the list. A rule left out keeps its value. */
async function putHandler(request: Request) {
	const access = await authorizeGatekeeper(request, true);
	if (access.error || !access.user) return access.error!;
	const body = await readObject(request);
	const { firstTime, unapproved } = body ?? {};
	if (!body || (firstTime !== undefined && typeof firstTime !== "boolean") || (unapproved !== undefined && typeof unapproved !== "boolean")) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
	if (firstTime === undefined && unapproved === undefined) return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
	await saveRules(access.env, access.user.id, { firstTime, unapproved });
	return answer(await overview(access.env, access.user.id));
}

export const GET = appGate("app-gatekeeper", getHandler);
export const PUT = appGate("app-gatekeeper", putHandler);
