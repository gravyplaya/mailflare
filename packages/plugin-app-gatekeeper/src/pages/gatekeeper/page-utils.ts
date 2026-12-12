/** Address of this app's API. */
export const API = "/api/gatekeeper";

/** Reads a route's answer, falling back to a fixed message when it carries none. */
export async function readAnswer<T>(response: Response, fallback: string): Promise<T> {
	const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
	if (!response.ok) throw new Error(data?.error || fallback);
	return data as T;
}

/** The sender's name where the header has one (`Name <a@b.test>` gives `Name`), else the address. */
export function senderName(sender: string): string {
	const match = /^\s*(.*?)\s*<[^<>]+>\s*$/.exec(sender);
	return (match?.[1] ? match[1].replace(/^"|"$/g, "") : sender).trim() || sender;
}

export function formatReceived(iso: string): string {
	const time = new Date(iso);
	return Number.isNaN(time.getTime()) ? "" : time.toLocaleString();
}
