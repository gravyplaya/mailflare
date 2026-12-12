import { and, desc, eq, lt } from "drizzle-orm";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { gatekeeperItems, gatekeeperSenders, gatekeeperSettings } from "@mailflare/plugin-sdk/host/db/schema";
import { ITEM_RETENTION_SECONDS, PAGE_ITEMS } from "./rules";

/**
 * The Gatekeeper list of one account, read and written by the plugin's own routes and job. The hook that adds
 * items works without an environment (`receive.ts`); these are everything else.
 */

export type GatekeeperItem = { id: string; messageId: string; sender: string; senderEmail: string; subject: string; receivedAt: string };
export type GatekeeperRules = { firstTime: boolean; unapproved: boolean };

/** The account's list, newest first. */
export async function listItems(env: CloudflareEnv, userId: string): Promise<GatekeeperItem[]> {
	const rows = await getDb(env)
		.select({ id: gatekeeperItems.id, messageId: gatekeeperItems.messageId, sender: gatekeeperItems.sender, senderEmail: gatekeeperItems.senderEmail, subject: gatekeeperItems.subject, receivedAt: gatekeeperItems.receivedAt })
		.from(gatekeeperItems).where(eq(gatekeeperItems.userId, userId)).orderBy(desc(gatekeeperItems.receivedAt)).limit(PAGE_ITEMS);
	return rows.map((row) => ({ ...row, receivedAt: row.receivedAt.toISOString() }));
}

/** Which rules the account uses; both when it never chose. */
export async function rulesOf(env: CloudflareEnv, userId: string): Promise<GatekeeperRules> {
	const [row] = await getDb(env).select({ firstTime: gatekeeperSettings.firstTime, unapproved: gatekeeperSettings.unapproved }).from(gatekeeperSettings).where(eq(gatekeeperSettings.userId, userId)).limit(1);
	return row ? { firstTime: row.firstTime, unapproved: row.unapproved } : { firstTime: true, unapproved: true };
}

/** Saves the rules the account chose; one left out keeps its value. */
export async function saveRules(env: CloudflareEnv, userId: string, rules: Partial<GatekeeperRules>): Promise<void> {
	const current = await rulesOf(env, userId);
	const next = { firstTime: rules.firstTime ?? current.firstTime, unapproved: rules.unapproved ?? current.unapproved };
	await getDb(env).insert(gatekeeperSettings).values({ userId, ...next })
		.onConflictDoUpdate({ target: gatekeeperSettings.userId, set: next });
}

/** Approves a sender for the account and takes their mail off the account's list. */
export async function approveSender(env: CloudflareEnv, userId: string, email: string): Promise<void> {
	const db = getDb(env);
	await db.delete(gatekeeperItems).where(and(eq(gatekeeperItems.userId, userId), eq(gatekeeperItems.senderEmail, email)));
	await db.insert(gatekeeperSenders).values({ userId, email }).onConflictDoNothing();
}

/** The daily job: items that have waited a month are removed. */
export async function pruneItems(env: CloudflareEnv, now = new Date()): Promise<void> {
	const cutoff = Math.floor(now.getTime() / 1000) - ITEM_RETENTION_SECONDS;
	await getDb(env).delete(gatekeeperItems).where(lt(gatekeeperItems.receivedAt, new Date(cutoff * 1000)));
}

/** Moves another account's list and approvals to this one, when an administrator hands over an account's data. */
export async function transferGatekeeper(env: CloudflareEnv, fromUserId: string, toUserId: string): Promise<void> {
	const db = getDb(env);
	const source = await db.select({ email: gatekeeperSenders.email, approvedAt: gatekeeperSenders.approvedAt }).from(gatekeeperSenders).where(eq(gatekeeperSenders.userId, fromUserId));
	if (source.length) {
		const target = new Set((await db.select({ email: gatekeeperSenders.email }).from(gatekeeperSenders).where(eq(gatekeeperSenders.userId, toUserId))).map((row) => row.email));
		await db.delete(gatekeeperSenders).where(eq(gatekeeperSenders.userId, fromUserId));
		const kept = source.filter((row) => !target.has(row.email));
		if (kept.length) await db.insert(gatekeeperSenders).values(kept.map((row) => ({ userId: toUserId, email: row.email, approvedAt: row.approvedAt }))).onConflictDoNothing();
	}
	// The receiving account's own rules stay what they were.
	await db.delete(gatekeeperSettings).where(eq(gatekeeperSettings.userId, fromUserId));
	await db.update(gatekeeperItems).set({ userId: toUserId }).where(eq(gatekeeperItems.userId, fromUserId));
}
