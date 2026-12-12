/** Address of the plugin's API; core serves it under /api/plugins/<id>/. */
export const API = "/api/calendar-sync";

/** Reads a plugin route's answer, falling back to a fixed message when it carries none. */
export async function readAnswer<T>(response: Response, fallback: string): Promise<T> {
	const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
	if (!response.ok) throw new Error(data?.error || fallback);
	return data as T;
}

export function formatSyncTime(iso: string | null): string {
	if (!iso) return "";
	const time = new Date(iso);
	return Number.isNaN(time.getTime()) ? "" : time.toLocaleString();
}
