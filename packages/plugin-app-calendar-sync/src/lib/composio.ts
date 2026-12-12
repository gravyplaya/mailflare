/**
 * Calls to Composio, the connection service that holds each linked Google account's credentials. Mailflare never
 * sees a Google token: every Google Calendar request goes through Composio's proxy endpoint, which adds them.
 */

const DEFAULT_COMPOSIO_BASE_URL = "https://backend.composio.dev";

type ComposioEnv = Pick<CloudflareEnv, "COMPOSIO_API_KEY" | "COMPOSIO_BASE_URL">;

export class ComposioError extends Error {
	status?: number;

	constructor(message: string, status?: number) {
		super(message);
		this.name = "ComposioError";
		this.status = status;
	}
}

export function isComposioConfigured(env: ComposioEnv): boolean {
	return Boolean(env.COMPOSIO_API_KEY);
}

function baseUrl(env: ComposioEnv): string {
	return (env.COMPOSIO_BASE_URL?.trim() || DEFAULT_COMPOSIO_BASE_URL).replace(/\/+$/, "");
}

/** One call to the Composio backend. A failure comes back as a value, so a caller can show it. */
export async function composioRequest<T>(
	env: ComposioEnv,
	path: string,
	init?: { method?: string; body?: unknown },
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
	const apiKey = env.COMPOSIO_API_KEY;
	if (!apiKey) return { ok: false, status: 400, error: "Composio is not configured on this installation" };
	try {
		const response = await fetch(`${baseUrl(env)}${path}`, {
			method: init?.method ?? "GET",
			headers: { "x-api-key": apiKey, ...(init?.body ? { "content-type": "application/json" } : {}) },
			body: init?.body ? JSON.stringify(init.body) : undefined,
		});
		const payload = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
		if (!response.ok) return { ok: false, status: response.status, error: payload?.error?.message ?? `Composio request failed (${response.status})` };
		return { ok: true, data: (payload ?? {}) as T };
	} catch {
		return { ok: false, status: 502, error: "Unable to reach Composio" };
	}
}

/**
 * A request to a Google API on behalf of one connected account. Throws `ComposioError`; its `status` is the status
 * Google answered with, which tells an expired sync cursor (410) from other failures.
 */
export async function composioProxy<T>(
	env: ComposioEnv,
	input: {
		connectedAccountId: string;
		method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
		endpoint: string;
		query?: Record<string, string | number | undefined>;
		body?: unknown;
	},
): Promise<T> {
	const parameters = Object.entries(input.query ?? {})
		.filter(([, value]) => value !== undefined && value !== "")
		.map(([name, value]) => ({ name, value: String(value), type: "query" as const }));
	const apiKey = env.COMPOSIO_API_KEY;
	if (!apiKey) throw new ComposioError("Composio is not configured on this installation");
	let response: Response;
	try {
		response = await fetch(`${baseUrl(env)}/api/v3.1/tools/execute/proxy`, {
			method: "POST",
			headers: { "x-api-key": apiKey, "content-type": "application/json" },
			body: JSON.stringify({
				connected_account_id: input.connectedAccountId,
				endpoint: input.endpoint,
				method: input.method,
				parameters,
				body: input.body ?? null,
			}),
		});
	} catch (error) {
		throw new ComposioError(error instanceof Error ? `Composio request failed: ${error.message}` : "Composio request failed");
	}
	let payload: { data?: T; status?: number; error?: { message?: string } };
	try {
		payload = (await response.json()) as typeof payload;
	} catch {
		throw new ComposioError(`Composio returned an invalid response (${response.status})`, response.status);
	}
	if (!response.ok) throw new ComposioError(payload.error?.message ?? `Composio request failed (${response.status})`, response.status);
	if (payload.status && payload.status >= 400) throw new ComposioError(`Google answered with status ${payload.status}`, payload.status);
	if (payload.data === undefined || payload.data === null) throw new ComposioError("Composio returned an empty response");
	return payload.data;
}
