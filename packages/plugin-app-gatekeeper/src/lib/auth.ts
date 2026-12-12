import { getEnv } from "@mailflare/plugin-sdk/host/lib/cloudflare";
import { getCurrentUser } from "@mailflare/plugin-sdk/host/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@mailflare/plugin-sdk/host/lib/auth/origin";

/**
 * The signed-in account for one request, or the response to return instead. These routes answer a session only, and
 * a change must come from this site.
 */
export async function authorizeGatekeeper(request: Request, change: boolean): Promise<{ env: CloudflareEnv; user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>> | null; error: Response | null }> {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return { env, user: null, error: Response.json({ error: "Unauthorized" }, { status: 401 }) };
	if (change && !hasValidSessionMutationOrigin(request)) return { env, user: null, error: Response.json({ error: "Invalid origin" }, { status: 403 }) };
	return { env, user, error: null };
}

/** Reads a small JSON object from the body; null when it is not one. */
export async function readObject(request: Request): Promise<Record<string, unknown> | null> {
	try {
		const body: unknown = await request.json();
		return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}
