import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import type { HookEvents, PluginContext, PluginRow } from "@mailflare/plugin-sdk";
import { addressOf, isListed, MAX_ITEMS_PER_ACCOUNT, toBoolean } from "./rules";

/**
 * Decides, as each message arrives, whether it belongs on the account's Gatekeeper list. The list is only a place to
 * review mail: the message itself is already stored and filed, and nothing here changes it.
 *
 * A plugin hook gets no environment, so this works through the plugin's own context: its tables and a read of the
 * message. Everything else the plugin does is in `store.ts`.
 */

type ReceiveEvent = HookEvents["message:afterReceive"]["event"];

/**
 * Lists the message when its sender is not approved and one of the account's rules matches: the sender is new to
 * the mailbox (by the spam filter's rule, which Mailflare passes with the event), or the account lists every sender
 * it has not approved. Approving a sender keeps their mail off the list from then on.
 */
export async function listIfUnapproved(event: ReceiveEvent, ctx: PluginContext): Promise<void> {
	const db = ctx.db;
	if (!db) return;
	const message = await ctx.messages?.get(event.messageId);
	// Mail filed as spam or deleted, and mail the account sent itself, is not waiting for a decision.
	if (!message || message.direction !== "inbound" || message.status !== "received") return;
	const sender = addressOf(message.from);
	if (!sender) return;

	const approved = await db.prepare("SELECT email FROM gatekeeper_senders WHERE user_id = ? AND email = ?").bind(event.userId, sender).first<PluginRow>();
	if (approved) return;

	const settings = await db.prepare("SELECT first_time, unapproved FROM gatekeeper_settings WHERE user_id = ?").bind(event.userId).first<PluginRow>();
	const rules = settings ? { firstTime: toBoolean(settings.first_time), unapproved: toBoolean(settings.unapproved) } : { firstTime: true, unapproved: true };
	if (!isListed(rules, event.firstTimeSender)) return;

	const counted = await db.prepare("SELECT COUNT(*) AS total FROM gatekeeper_items WHERE user_id = ?").bind(event.userId).first<PluginRow>();
	if (Number(counted?.total ?? 0) >= MAX_ITEMS_PER_ACCOUNT) return;
	await db.prepare("INSERT INTO gatekeeper_items (id, user_id, mailbox_id, message_id, sender_email, sender, subject, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
		.bind(newId("gki"), event.userId, event.mailboxId, event.messageId, sender, message.from, message.subject ?? "", Math.floor(Date.now() / 1000))
		.run();
}
