import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { eq as coreEq } from "drizzle-orm";

/* The Gatekeeper plugin against a real database, through the same host core uses. */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-gatekeeper-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export * as host from "./src/lib/plugins/host.ts";
			export { pluginContext } from "./src/lib/plugins/context.ts";
			export { applyPendingMigrations } from "./src/lib/migrations/service.ts";
			export { applyPluginMigrations } from "./src/lib/plugins/migrations.ts";
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { getDb } from "./src/db/index.ts";
			export * as schema from "./src/db/schema/index.ts";
			export { isFirstTimeSender } from "./src/lib/spam/engine.ts";
			export { default as gatekeeper } from "./packages/plugin-app-gatekeeper/src/index.ts";
			export * as store from "./packages/plugin-app-gatekeeper/src/lib/store.ts";
		`,
		resolveDir: root,
		sourcefile: "gatekeeper-entry.ts",
	},
	outfile: join(outDir, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	external: ["better-sqlite3", "drizzle-orm", "drizzle-orm/*", "@electric-sql/pglite", "pg", "postgres", "mysql2", "mysql2/*", "@neondatabase/serverless", "@planetscale/database", "@libsql/client", "bun:sqlite"],
	logLevel: "silent",
	plugins: [{ name: "next-esm", setup(builder) { builder.onResolve({ filter: /^next\/(server|headers)$/ }, (args) => ({ path: `${args.path}.js`, external: true })); } }],
});

process.env.MAILFLARE_DB_DIALECT = "sqlite";
const core = await import(pathToFileURL(join(outDir, "entry.mjs")).href);

async function setup(t, beforePluginMigrations = async () => {}) {
	const database = new core.SqliteDatabase(join(outDir, `gatekeeper-${Math.random()}.sqlite`));
	t.after(() => database.db.close());
	await core.applyPendingMigrations(database);
	const db = core.getDb({ DB: database });
	await db.insert(core.schema.users).values({ id: "owner", email: "owner@example.com", passwordHash: "x", name: "Owner", role: "admin" });
	await db.insert(core.schema.users).values({ id: "other", email: "other@example.com", passwordHash: "x", name: "Other" });
	await db.insert(core.schema.domains).values({ id: "domain", userId: "owner", hostname: "example.com", zoneId: "z" });
	await db.insert(core.schema.mailboxes).values({ id: "mbx", userId: "owner", domainId: "domain", localPart: "me", type: "shared" });
	await beforePluginMigrations(db);
	// The app arrives off; switching it on runs its own migrations.
	await core.applyPluginMigrations(database, "sqlite", { includeDisabled: true });
	await db.insert(core.schema.pluginStates).values({ pluginId: "app-gatekeeper", enabled: true, updatedAt: new Date() });
	const env = { DB: database };
	return { env, db, receive: (event) => core.host.emitAfterReceive(env, event) };
}

const message = (db, id, from, extra = {}) => db.insert(core.schema.messages).values({ id, userId: "owner", mailboxId: "mbx", direction: "inbound", fromAddr: from, toAddr: "me@example.com", subject: `Subject ${id}`, status: "received", ...extra });
const items = async (db, userId = "owner") => (await db.select().from(core.schema.gatekeeperItems).where(coreEq(core.schema.gatekeeperItems.userId, userId))).map((item) => item.messageId).sort();

test("mail from a sender who is new, or not approved, is listed; approving the sender ends it", async (t) => {
	const { env, db, receive } = await setup(t);
	await message(db, "m1", "New Sender <new@example.org>");
	await receive({ messageId: "m1", mailboxId: "mbx", userId: "owner", firstTimeSender: true });
	await message(db, "m2", "new@example.org");
	await receive({ messageId: "m2", mailboxId: "mbx", userId: "owner", firstTimeSender: false });
	assert.deepEqual(await items(db), ["m1", "m2"], "both rules are on: unapproved mail is listed whether or not the sender is new");
	const [stored] = await db.select().from(core.schema.gatekeeperItems).where(coreEq(core.schema.gatekeeperItems.messageId, "m1"));
	assert.deepEqual([stored.sender, stored.senderEmail, stored.subject], ["New Sender <new@example.org>", "new@example.org", "Subject m1"]);

	await core.store.approveSender(env, "other", "new@example.org");
	assert.deepEqual(await items(db), ["m1", "m2"], "another account's approval changes nothing here");
	await core.store.approveSender(env, "owner", "new@example.org");
	assert.deepEqual(await items(db), []);
	await message(db, "m3", "new@example.org");
	await receive({ messageId: "m3", mailboxId: "mbx", userId: "owner", firstTimeSender: true });
	assert.deepEqual(await items(db), [], "an approved sender's mail is no longer listed");
});

test("the account chooses which rule puts mail on the list", async (t) => {
	const { env, db, receive } = await setup(t);
	await core.store.saveRules(env, "owner", { unapproved: false });
	await message(db, "known", "known@example.org");
	await receive({ messageId: "known", mailboxId: "mbx", userId: "owner", firstTimeSender: false });
	await message(db, "fresh", "fresh@example.org");
	await receive({ messageId: "fresh", mailboxId: "mbx", userId: "owner", firstTimeSender: true });
	await message(db, "unknown", "unknown@example.org");
	await receive({ messageId: "unknown", mailboxId: "mbx", userId: "owner", firstTimeSender: null });
	assert.deepEqual(await items(db), ["fresh"], "only new senders; an unknown sender is not known to be new");
	assert.deepEqual(await core.store.rulesOf(env, "owner"), { firstTime: true, unapproved: false });

	await core.store.saveRules(env, "owner", { firstTime: false });
	await message(db, "later", "later@example.org");
	await receive({ messageId: "later", mailboxId: "mbx", userId: "owner", firstTimeSender: true });
	assert.deepEqual(await items(db), ["fresh"], "no rule is on: nothing is listed");
});

test("spam and deleted mail are not listed", async (t) => {
	const { db, receive } = await setup(t);
	for (const [id, status] of [["s1", "spam"], ["s2", "trash"], ["s3", "archived"]]) {
		await message(db, id, `${id}@example.org`, { status });
		await receive({ messageId: id, mailboxId: "mbx", userId: "owner", firstTimeSender: true });
	}
	assert.deepEqual(await items(db), []);
	await message(db, "kept", "kept@example.org");
	await receive({ messageId: "kept", mailboxId: "mbx", userId: "owner", firstTimeSender: true });
	assert.deepEqual(await items(db), ["kept"]);
});

test("senders the fork's old Gatekeeper approved are approved from the start", async (t) => {
	const { env, db, receive } = await setup(t);
	// An installation that upgrades has its contacts before this migration runs; start it over with some in place.
	for (const table of ["gatekeeper_items", "gatekeeper_settings", "gatekeeper_senders"]) await env.DB.prepare(`DROP TABLE ${table}`).run();
	await env.DB.prepare("DELETE FROM d1_migrations WHERE name = ?").bind("0900_gatekeeper.sql").run();
	await db.insert(core.schema.contacts).values([{ id: "c1", userId: "owner", email: "old@example.org" }, { id: "c2", userId: "owner", email: "vip@example.org" }, { id: "c3", userId: "owner", email: "stranger@example.org" }]);
	// The two columns are the fork's and are not part of the schema Mailflare selects, so they are set directly.
	await env.DB.prepare("UPDATE contacts SET approved = 1 WHERE id = 'c1'").run();
	await env.DB.prepare("UPDATE contacts SET priority = 1 WHERE id = 'c2'").run();
	await core.applyPendingMigrations(env.DB);
	assert.deepEqual((await db.select().from(core.schema.gatekeeperSenders).all()).map((row) => row.email).sort(), ["old@example.org", "vip@example.org"]);
	for (const id of ["old", "vip", "stranger"]) {
		await message(db, id, `${id}@example.org`);
		await receive({ messageId: id, mailboxId: "mbx", userId: "owner", firstTimeSender: false });
	}
	assert.deepEqual(await items(db), ["stranger"]);
	assert.deepEqual(await core.store.listItems(env, "other"), []);
});

test("Mailflare's own rule for a new sender: a contact, or an address seen before, is not new", async (t) => {
	const { db } = await setup(t);
	const ask = (sender) => core.isFirstTimeSender(db, { userId: "owner", mailboxId: "mbx", sender });
	assert.equal(await ask("New@Example.org"), true);
	await db.insert(core.schema.contacts).values({ id: "c1", userId: "owner", email: "new@example.org", name: "New" });
	assert.equal(await ask("new@example.org"), false, "a saved contact");
	assert.equal(await ask("once@example.org"), true);
	// The filter counts the message it just analysed, so an address seen once is still new.
	await db.insert(core.schema.spamReputation).values({ mailboxId: "mbx", type: "email", key: "once@example.org", messagesSeen: 1 });
	assert.equal(await ask("once@example.org"), true);
	await db.update(core.schema.spamReputation).set({ messagesSeen: 2 });
	assert.equal(await ask("once@example.org"), false, "an address that wrote before");
	assert.equal(await ask(""), false);
});

test("items the account never decided about are removed after a month", async (t) => {
	const { env, db } = await setup(t);
	const now = new Date("2026-06-15T12:00:00Z");
	await message(db, "m-old", "a@example.org");
	await message(db, "m-new", "b@example.org");
	const month = 30 * 86_400_000;
	await db.insert(core.schema.gatekeeperItems).values([
		{ id: "old", userId: "owner", mailboxId: "mbx", messageId: "m-old", senderEmail: "a@example.org", sender: "A", subject: "Old", receivedAt: new Date(now.getTime() - month - 86_400_000) },
		{ id: "new", userId: "owner", mailboxId: "mbx", messageId: "m-new", senderEmail: "b@example.org", sender: "B", subject: "New", receivedAt: new Date(now.getTime() - month + 86_400_000) },
	]);
	await core.store.pruneItems(env, now);
	assert.deepEqual((await db.select().from(core.schema.gatekeeperItems).all()).map((row) => row.id), ["new"]);
});
