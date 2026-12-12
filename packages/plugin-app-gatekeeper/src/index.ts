import { definePlugin } from "@mailflare/plugin-sdk";
import type { HookEvents, PluginContext } from "@mailflare/plugin-sdk";

/**
 * The Gatekeeper list. As mail arrives, a hook decides whether it belongs on the account's list: its sender is not
 * approved and is new to the mailbox, or the account lists every sender it has not approved. The page shows the
 * list and lets the account approve senders; the mail itself stays in the inbox.
 *
 * Like the other apps, nothing this file loads reaches the Workers runtime: each piece is loaded when it first runs,
 * and the request handlers live in `./routes.ts`.
 */

type ReceiveEvent = HookEvents["message:afterReceive"]["event"];

export default definePlugin({
	id: "app-gatekeeper",
	version: "1.0.0",
	mailflare: ">=0.6.0",
	name: "Gatekeeper",
	description: "A list of mail from senders you have not approved yet, or who are new to you.",
	capabilities: ["tables", "messages:read"],
	tables: ["gatekeeper_senders", "gatekeeper_items", "gatekeeper_settings"],
	hooks: {
		"message:afterReceive": {
			handler: (event: ReceiveEvent, ctx: PluginContext) => import("./lib/receive").then((module) => module.listIfUnapproved(event, ctx)),
		},
	},
	registers: {
		"app.jobs": [
			{ id: "gatekeeper-prune", name: "Gatekeeper list clean-up", schedule: "daily", run: async ({ env, now }) => (await import("./lib/store")).pruneItems(env as CloudflareEnv, now) },
		],
		"account.events": [
			{
				id: "gatekeeper-transfer",
				event: "user.transferred",
				handler: async ({ env, userId, toUserId }) => {
					if (toUserId) await (await import("./lib/store")).transferGatekeeper(env as CloudflareEnv, userId, toUserId);
				},
			},
		],
	},
});
