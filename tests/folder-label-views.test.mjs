import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-folder-label-views-"));
after(() => {
	rmSync(outDir, { recursive: true, force: true });
	delete globalThis.labelViewsFixture;
});

const mocks = {
	"@/lib/apps/gate": "export const appGate = (_id, handler) => handler;",
	"@/lib/cloudflare": "export function getEnv() { return globalThis.labelViewsFixture.env; }",
	"@/lib/auth/cookies": "export async function getCurrentUser() { return globalThis.labelViewsFixture.user; }",
	"@/lib/contacts/service": "export async function getContactDisplayNameMap() { return new Map(); } export async function upsertContactFromAddress() { return null; }",
	"@/lib/plugins/host": "export async function scopeUnifiedMailboxes(_env, _user, mailboxIds) { return mailboxIds; } export async function decorateMessageList() { return new Map(); }",
};

await build({
	stdin: {
		contents: `
			export { GET as getMessages } from "./packages/plugin-app-email/src/routes/messages/route.ts";
			export { GET as getNavigation } from "./packages/plugin-app-email/src/routes/messages/navigation/route.ts";
			export { GET as getCounts } from "./packages/plugin-app-email/src/routes/messages/counts/route.ts";
			export { getMessageQueryParams } from "./src/hooks/utils.ts";
			export { getListMembershipContext, messageMatchesFolder } from "./src/lib/messages/list-membership.ts";
			export { applyFolderLabel, setConversationLabel } from "./src/lib/labels/service.ts";
			export { getDb } from "./src/db/index.ts";
		`,
		resolveDir: root,
		loader: "ts",
	},
	outfile: join(outDir, "bundle.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	packages: "external",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
	plugins: [{
		name: "label-views-mocks",
		setup(builder) {
			builder.onResolve({ filter: /^next\/server$/ }, () => ({ path: "next/server.js", external: true }));
			builder.onResolve({ filter: /^@\/lib\// }, (args) => args.path in mocks ? { path: args.path, namespace: "mock" } : undefined);
			builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({ contents: mocks[args.path], loader: "js" }));
		},
	}],
});

await build({
	entryPoints: {
		importService: join(root, "src/lib/import/service.ts"),
		jmapProcessor: join(root, "packages/plugin-app-email/src/jmap/processor.ts"),
		database: join(root, "server/runtime/sqlite-database.ts"),
		migrate: join(root, "server/runtime/migrate.ts"),
	},
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	alias: { "next/headers": "next/headers.js", "next/server": "next/server.js", "cloudflare:workers": "./server/runtime/cloudflare-workers.ts" },
	external: ["better-sqlite3", "drizzle-orm", "drizzle-orm/*", "postal-mime", "next/headers.js", "next/server.js"],
	logLevel: "silent",
});

const app = await import(pathToFileURL(join(outDir, "bundle.mjs")).href);
const { importMessagesToMailbox } = await import(pathToFileURL(join(outDir, "importService.mjs")).href);
const { processRequest } = await import(pathToFileURL(join(outDir, "jmapProcessor.mjs")).href);
const { SqliteDatabase } = await import(pathToFileURL(join(outDir, "database.mjs")).href);
const { applyMigrations } = await import(pathToFileURL(join(outDir, "migrate.mjs")).href);

const seconds = (date) => Math.floor(date.getTime() / 1000);

async function createFixture(t) {
	const database = new SqliteDatabase(":memory:");
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	const now = seconds(new Date());
	const run = (sql, ...params) => database.db.prepare(sql).run(...params);
	run("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ('u1', 'u1@example.com', 'User', 'x', 'admin', ?)", now);
	run("INSERT INTO domains (id, user_id, hostname, zone_id, created_at) VALUES ('d1', 'u1', 'example.com', 'zone', ?)", now);
	run("INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at) VALUES ('mb1', 'u1', 'd1', 'u1', 'personal', ?)", now);
	run("INSERT INTO folders (id, user_id, mailbox_id, name, color, created_at) VALUES ('fld_work', 'u1', 'mb1', 'Work', '#2563eb', ?)", now);
	run("INSERT INTO folders (id, user_id, mailbox_id, name, color, created_at) VALUES ('fld_receipts', 'u1', 'mb1', 'Receipts', '#16a34a', ?)", now);
	run("INSERT INTO mailbox_promotion_settings (mailbox_id, mode, updated_at) VALUES ('mb1', 'separate', ?)", now);

	const storedObjects = new Map();
	const env = {
		DB: database,
		BUCKET: {
			put: async (key, value) => storedObjects.set(key, value),
			delete: async (key) => storedObjects.delete(key),
		},
	};
	const user = { id: "u1", email: "u1@example.com", name: "User", role: "admin" };
	globalThis.labelViewsFixture = { env, user };

	const addMessage = (id, opts = {}) => {
		const {
			status = "received",
			direction = "inbound",
			read = false,
			folderId = null,
			threadId = `thr_${id}`,
			category = null,
			snoozedUntil = null,
			createdAt = now,
		} = opts;
		run(
			`INSERT INTO messages (id, user_id, mailbox_id, folder_id, direction, from_addr, to_addr, subject, snippet, status, read, thread_id, category, snoozed_until, created_at)
			 VALUES (?, 'u1', 'mb1', ?, ?, 'sender@example.com', 'u1@example.com', ?, 'snippet', ?, ?, ?, ?, ?, ?)`,
			id, folderId, direction, `Subject ${id}`, status, Number(read), threadId, category, snoozedUntil, createdAt,
		);
	};

	const label = (folderId, threadKey) => app.applyFolderLabel(app.getDb(env), "mb1", threadKey, folderId);

	return { database, env, run, addMessage, label, now };
}

test("label view, navigation and counts include archived IMAP folders, sent, snoozed, promotions and legacy folder_id rows", async (t) => {
	const { addMessage, label, now } = await createFixture(t);
	const future = now + 3600;

	// Custom IMAP folder / archived labelled mail (unread)
	addMessage("m_archived", { status: "archived", read: false, createdAt: now + 10 });
	await label("fld_work", "thr_m_archived");

	// Inbox labelled mail (read)
	addMessage("m_inbox", { status: "received", read: true, createdAt: now + 9 });
	await label("fld_work", "thr_m_inbox");

	// Sent mail in a labelled conversation (outbound unread flag should not add to unread badge)
	addMessage("m_sent", { status: "sent", direction: "outbound", read: false, createdAt: now + 8 });
	await label("fld_work", "thr_m_sent");

	// Snoozed labelled mail (unread)
	addMessage("m_snoozed", { status: "received", read: false, snoozedUntil: future, createdAt: now + 7 });
	await label("fld_work", "thr_m_snoozed");

	// Promotion in a separate-mode mailbox with a label (read)
	addMessage("m_promo", { status: "received", read: true, category: "promotions", createdAt: now + 6 });
	await label("fld_work", "thr_m_promo");

	// Legacy/imported message with only messages.folder_id set (unread)
	addMessage("m_legacy", { status: "received", read: false, folderId: "fld_work", createdAt: now + 5 });

	// Message with BOTH messages.folder_id and conversation_labels (must not be double-counted)
	addMessage("m_both", { status: "archived", read: false, folderId: "fld_work", createdAt: now + 4 });
	await label("fld_work", "thr_m_both");

	// Excluded statuses even when carrying the label
	addMessage("m_trash", { status: "trash", read: false, createdAt: now + 3 });
	await label("fld_work", "thr_m_trash");
	addMessage("m_spam", { status: "spam", read: false, createdAt: now + 2 });
	await label("fld_work", "thr_m_spam");
	addMessage("m_draft", { status: "draft", direction: "outbound", read: true, createdAt: now + 1 });
	await label("fld_work", "thr_m_draft");
	addMessage("m_legacy_trash", { status: "trash", read: false, folderId: "fld_work", createdAt: now });

	const expectedIds = ["m_archived", "m_inbox", "m_sent", "m_snoozed", "m_promo", "m_legacy", "m_both"];

	// Ungrouped list
	const listRes = await app.getMessages(new Request("https://mail.example/api/messages?mailboxId=mb1&labelId=fld_work"));
	assert.equal(listRes.status, 200);
	const listData = await listRes.json();
	assert.deepEqual(listData.messages.map((m) => m.id), expectedIds);
	assert.equal(listData.total, expectedIds.length);

	// Grouped list
	const groupedRes = await app.getMessages(new Request("https://mail.example/api/messages?mailboxId=mb1&labelId=fld_work&group=thread"));
	assert.equal(groupedRes.status, 200);
	const groupedData = await groupedRes.json();
	assert.deepEqual(groupedData.messages.map((m) => m.id), expectedIds);

	// Reader navigation matches list
	const navRes = await app.getNavigation(new Request("https://mail.example/api/messages/navigation?folder=inbox&mailboxId=mb1&labelId=fld_work"));
	assert.equal(navRes.status, 200);
	const navData = await navRes.json();
	assert.deepEqual(navData.messages.map((m) => m.id), expectedIds);

	// Counts match list without double counting m_both or counting outbound m_sent as unread
	const countsRes = await app.getCounts(new Request("https://mail.example/api/messages/counts?mailboxId=mb1"));
	assert.equal(countsRes.status, 200);
	const { counts } = await countsRes.json();
	assert.deepEqual(counts.customFolders.fld_work, { total: 7, unread: 4 });
});

test("importing messages into a folder archives them, applies conversation_labels, and shows them in the label view", async (t) => {
	const { database, env } = await createFixture(t);
	const raw = new TextEncoder().encode([
		"From: Billing <billing@vendor.test>",
		"To: User <u1@example.com>",
		"Subject: Invoice #42",
		"Message-ID: <inv-42@vendor.test>",
		"Date: Tue, 2 Feb 2021 10:00:00 +0000",
		"",
		"Paid.",
	].join("\r\n")).buffer;

	const first = await importMessagesToMailbox(env, {
		userId: "u1",
		mailboxId: "mb1",
		destination: { type: "folder", folderId: "fld_work" },
		messages: [{ filename: "inv.eml", raw, read: false }],
	});
	assert.deepEqual(first, { imported: 1, skipped: 0, errors: [] });

	const stored = database.db.prepare("SELECT id, status, folder_id FROM messages").get();
	assert.equal(stored.status, "archived");
	assert.equal(stored.folder_id, null);

	// Re-importing the same message into a second folder adds the second label too.
	const second = await importMessagesToMailbox(env, {
		userId: "u1",
		mailboxId: "mb1",
		destination: { type: "folder", folderId: "fld_receipts" },
		messages: [{ filename: "inv.eml", raw, read: false }],
	});
	assert.deepEqual(second, { imported: 0, skipped: 1, errors: [] });

	// Visible in both labels, not in Inbox.
	const inbox = await (await app.getMessages(new Request("https://mail.example/api/messages?mailboxId=mb1&direction=inbound&status=received"))).json();
	assert.equal(inbox.messages.length, 0);

	const work = await (await app.getMessages(new Request("https://mail.example/api/messages?mailboxId=mb1&labelId=fld_work"))).json();
	assert.deepEqual(work.messages.map((m) => m.id), [stored.id]);

	const receipts = await (await app.getMessages(new Request("https://mail.example/api/messages?mailboxId=mb1&labelId=fld_receipts"))).json();
	assert.deepEqual(receipts.messages.map((m) => m.id), [stored.id]);
});

test("client query params and optimistic list membership match cross-folder label views", () => {
	const params = app.getMessageQueryParams("inbox", "mb1", { labelId: "fld_work", group: "thread" });
	assert.equal(params.get("labelId"), "fld_work");
	assert.equal(params.get("status"), null);
	assert.equal(params.get("direction"), null);
	assert.equal(params.get("mailboxId"), "mb1");

	assert.deepEqual(app.getListMembershipContext(params), { folder: "inbox", labelId: "fld_work" });

	const now = Date.parse("2026-12-24T12:00:00.000Z");
	const base = { status: "received", folderId: null, snoozedUntil: null, starred: false };
	assert.equal(app.messageMatchesFolder({ ...base, status: "archived" }, "inbox", null, now, "fld_work"), true);
	assert.equal(app.messageMatchesFolder({ ...base, status: "sent" }, "inbox", null, now, "fld_work"), true);
	assert.equal(app.messageMatchesFolder({ ...base, snoozedUntil: "2026-12-25T12:00:00.000Z" }, "inbox", null, now, "fld_work"), true);
	assert.equal(app.messageMatchesFolder({ ...base, status: "trash" }, "inbox", null, now, "fld_work"), false);
	assert.equal(app.messageMatchesFolder({ ...base, status: "spam" }, "inbox", null, now, "fld_work"), false);
	assert.equal(app.messageMatchesFolder({ ...base, status: "draft" }, "inbox", null, now, "fld_work"), false);
});

test("JMAP Mailbox/get, Email/query, Email/get and Email/changes include conversation_labels across archived and inbox mail", async (t) => {
	const { env, addMessage, label, now } = await createFixture(t);
	const db = app.getDb(env);
	const jmapCtx = () => ({
		env,
		db,
		auth: { userId: "u1", email: "u1@example.com", scopes: ["jmap"], mailboxIds: null, user: { id: "u1", email: "u1@example.com", role: "admin" } },
		accountId: "u1",
		origin: "http://test",
		createdIds: {},
	});
	const jmapCall = async (methodCalls) => {
		const res = await processRequest(jmapCtx(), {
			using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
			methodCalls,
		});
		return res.methodResponses;
	};

	addMessage("m_archived", { status: "archived", read: false, createdAt: now + 10 });
	await label("fld_work", "thr_m_archived");
	await label("fld_receipts", "thr_m_archived");

	addMessage("m_inbox", { status: "received", read: true, createdAt: now + 9 });
	await label("fld_work", "thr_m_inbox");

	addMessage("m_unfiled", { status: "received", read: false, createdAt: now + 8 });

	addMessage("m_legacy", { status: "received", read: false, folderId: "fld_work", createdAt: now + 7 });

	// Both legacy folder_id and conversation_labels: must not double-count.
	addMessage("m_both", { status: "archived", read: false, folderId: "fld_work", createdAt: now + 6 });
	await label("fld_work", "thr_m_both");

	// Excluded statuses even when carrying the label.
	addMessage("m_trash", { status: "trash", read: false, createdAt: now + 5 });
	await label("fld_work", "thr_m_trash");

	const workRef = "mb1~f~fld_work";
	const receiptsRef = "mb1~f~fld_receipts";

	// Mailbox/get counts include labelled archived + inbox + legacy rows without double counting or trash.
	const [[, mbGet]] = await jmapCall([["Mailbox/get", { accountId: "u1", ids: null }, "m"]]);
	const workBox = mbGet.list.find((m) => m.id === workRef);
	const receiptsBox = mbGet.list.find((m) => m.id === receiptsRef);
	assert.equal(workBox.totalEmails, 4);
	assert.equal(workBox.unreadEmails, 3);
	assert.equal(receiptsBox.totalEmails, 1);
	assert.equal(receiptsBox.unreadEmails, 1);

	// Email/query inMailbox custom folder returns labelled archived, inbox, and legacy rows.
	const [[, inWork], [, notInWork], [, otherThanWork]] = await jmapCall([
		["Email/query", { accountId: "u1", filter: { inMailbox: workRef }, sort: [{ property: "receivedAt", isAscending: false }], calculateTotal: true }, "q1"],
		["Email/query", { accountId: "u1", filter: { operator: "NOT", conditions: [{ inMailbox: workRef }] } }, "q2"],
		["Email/query", { accountId: "u1", filter: { inMailboxOtherThan: [workRef] } }, "q3"],
	]);
	assert.deepEqual(inWork.ids, ["m_archived", "m_inbox", "m_legacy", "m_both"]);
	assert.equal(inWork.total, 4);
	assert.deepEqual(notInWork.ids.sort(), ["m_trash", "m_unfiled"]);
	assert.deepEqual(otherThanWork.ids.sort(), ["m_trash", "m_unfiled"]);

	// Email/get returns both the system role mailbox and all applied custom folder labels.
	const [[, emailGetRes]] = await jmapCall([
		["Email/get", { accountId: "u1", ids: ["m_archived", "m_inbox", "m_trash"], properties: ["id", "mailboxIds"] }, "g"],
	]);
	const byId = new Map(emailGetRes.list.map((e) => [e.id, e.mailboxIds]));
	assert.deepEqual(byId.get("m_archived"), { "mb1~archive": true, [workRef]: true, [receiptsRef]: true });
	assert.deepEqual(byId.get("m_inbox"), { "mb1~inbox": true, [workRef]: true });
	assert.deepEqual(byId.get("m_trash"), { "mb1~trash": true });

	// Removing a label advances JMAP state, reports the message in Email/changes, and updates counts & query results.
	const beforeState = emailGetRes.state;
	const ok = await app.setConversationLabel(db, { mailboxId: "mb1", threadKey: "thr_m_inbox", threadKeys: ["thr_m_inbox", "m_inbox"] }, "fld_work", false);
	assert.equal(ok, true);

	const [[, changesRes], [, mbAfter], [, inWorkAfter]] = await jmapCall([
		["Email/changes", { accountId: "u1", sinceState: beforeState }, "c"],
		["Mailbox/get", { accountId: "u1", ids: [workRef] }, "m2"],
		["Email/query", { accountId: "u1", filter: { inMailbox: workRef } }, "q4"],
	]);
	assert.notEqual(changesRes.newState, beforeState);
	assert.deepEqual(changesRes.updated, ["m_inbox"]);
	assert.equal(mbAfter.list[0].totalEmails, 3);
	assert.deepEqual(inWorkAfter.ids, ["m_archived", "m_legacy", "m_both"]);
});
