/** The rules of the Gatekeeper list, as plain values and functions. */

/** At most this many unreviewed items per account; the daily job removes the oldest. */
export const MAX_ITEMS_PER_ACCOUNT = 1000;
/** How long an item stays on the list when the account does not decide. */
export const ITEM_RETENTION_SECONDS = 30 * 24 * 60 * 60;
/** How many items the page loads at once. */
export const PAGE_ITEMS = 500;

/** The address in a From header, in lower case: `Name <a@b.test>` gives `a@b.test`. */
export function addressOf(from: string): string {
	const bracketed = /<([^<>]+)>/.exec(from);
	return (bracketed?.[1] ?? from).trim().toLowerCase();
}

/** A boolean column as each database returns it: a boolean, 0 or 1, or the bytes of one. */
export function toBoolean(value: unknown): boolean {
	if (typeof value === "boolean") return value;
	if (typeof value === "bigint") return value > 0n;
	if (typeof value === "number") return value !== 0;
	if (value instanceof Uint8Array) return value[0] === 1;
	return value === "1" || value === "true";
}

/** Whether a message belongs on the list, given the account's rules and what Mailflare knows about the sender. */
export function isListed(rules: { firstTime: boolean; unapproved: boolean }, firstTimeSender: boolean | null): boolean {
	return rules.unapproved || (rules.firstTime && firstTimeSender === true);
}
