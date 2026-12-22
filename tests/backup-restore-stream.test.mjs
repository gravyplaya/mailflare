import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { memoryBucket } from "./helpers/memory-bucket.mjs";
import { createdMigrationTables } from "../scripts/plugin-migration-files.mjs";
import Database from "better-sqlite3";

/*
 * Restoring a backup the installation keeps in storage. It is read as a stream, in small pieces, so this checks that
 * such a restore ends exactly like one from a file held in memory, and that a damaged backup changes nothing.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-backup-restore-stream-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
await build({
	stdin: { contents: 'export * from "./src/lib/backups/export"; export * from "./src/lib/backups/recovery"; export * from "./src/lib/backups/restore-service";', resolveDir: root, loader: "ts" },
	outfile: join(outDir, "backup.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
	banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
const backup = await import(pathToFileURL(join(outDir, "backup.mjs")).href);
const { restoreDatabaseRecords, restoreStoredBackup, restoreStoredWithChoices, previewStoredBackup } = backup;
const { migrations } = JSON.parse(readFileSync(join(root, "src/lib/migrations/bundle.json"), "utf8"));
// The apps' own migrations, as an installation has them once its apps were switched on.
const generated = JSON.parse(readFileSync(join(root, "src/plugins/generated-migrations.json"), "utf8"));

/** Like D1: each statement on its own commits, `batch` is one transaction that rolls back on any failure. */
function d1(sqlite) {
	const prepare = (sql) => {
		const statement = {
			sql,
			values: [],
			bind(...values) { statement.values = values; return statement; },
			async all() { return { results: sqlite.prepare(sql).all(...statement.values), success: true, meta: {} }; },
			async run() { const result = sqlite.prepare(sql).run(...statement.values); return { results: [], success: true, meta: { changes: result.changes } }; },
			async first(column) { const row = sqlite.prepare(sql).get(...statement.values); return (column ? row?.[column] : row) ?? null; },
		};
		return statement;
	};
	return {
		prepare,
		async batch(statements) {
			sqlite.exec("BEGIN");
			try {
				const results = [];
				for (const statement of statements) results.push(await statement.run());
				sqlite.exec("COMMIT");
				return results;
			} catch (error) {
				sqlite.exec("ROLLBACK");
				throw error;
			}
		},
	};
}

function database() {
	const sqlite = new Database(":memory:");
	sqlite.pragma("foreign_keys = ON");
	for (const migration of migrations) for (const statement of migration.statements) sqlite.exec(statement);
	// Core creates the tables the apps inherited from it. Their own numbered files run here too, as they do on an
	// installation: without them a restore preview reports the app's migrations as pending.
	const present = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
	for (const plugin of generated.plugins) {
		for (const file of plugin.migrations.sqlite) {
			const tables = [...createdMigrationTables([file])];
			if (file.baseline && tables.length && tables.every((table) => present.get(table))) continue;
			for (const statement of file.statements) sqlite.exec(statement);
		}
	}
	return sqlite;
}

/** Every row of the tables a restore replaces, in a stable order, to compare two databases. */
function contents(sqlite) {
	const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('d1_migrations', 'backup_restore_state') ORDER BY name").all().map((row) => row.name);
	return Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`SELECT * FROM ${table}`).all().map((row) => JSON.stringify(row)).sort()]));
}

/** An in-memory bucket whose objects are served as a stream of very small pieces, the way storage does. */
function streamingBucket() {
	const bucket = memoryBucket();
	const opened = new Map();
	bucket.get = async (key) => {
		const object = bucket.objects.get(key);
		if (!object) return null;
		opened.set(key, (opened.get(key) ?? 0) + 1);
		const bytes = object.bytes;
		const body = new ReadableStream({
			start(controller) {
				// Five bytes at a time splits records, and the multi-byte characters in them, across pieces.
				for (let offset = 0; offset < bytes.length; offset += 5) controller.enqueue(bytes.slice(offset, offset + 5));
				controller.close();
			},
		});
		return { body, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
	};
	return { bucket, opened };
}

function seed(sqlite) {
	sqlite.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1', 'u1@example.test', 'Anné 😀', 'x', 1)").run();
	sqlite.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u2', 'u2@example.test', 'Bo', 'x', 1)").run();
	sqlite.prepare("INSERT INTO domains (id, user_id, hostname, zone_id, created_at) VALUES ('d1', 'u1', 'example.test', 'z', 1)").run();
	sqlite.prepare("INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at) VALUES ('m1', 'u1', 'd1', 'me', 'private', 1)").run();
	sqlite.prepare("INSERT INTO contacts (id, user_id, email, source, created_at) VALUES ('c1', 'u1', 'friend@example.org', 'inbound', 1)").run();
	sqlite.prepare("INSERT INTO contacts (id, user_id, email, source, created_at) VALUES ('c2', 'u1', 'other@example.org', 'inbound', 1)").run();
	for (const [id, subject] of [["msg1", "Hello"], ["msg2", "A longer subject with \"quotes\" and {braces}"], ["msg3", "Bye"]]) {
		sqlite.prepare("INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, subject, status, created_at) VALUES (?, 'u1', 'm1', 'inbound', 'friend@example.org', 'me@example.test', ?, 'received', 1)").run(id, subject);
	}
	sqlite.prepare("INSERT INTO plugin_states (plugin_id, enabled, updated_at) VALUES ('app-drive', 1, 1)").run();
}

test("a backup restored from storage, in small pieces, gives the same database as one restored from memory", async () => {
	const source = database();
	seed(source);
	const bytes = new Uint8Array(await backup.exportDatabaseRecords(d1(source)));
	const document = JSON.parse(new TextDecoder().decode(bytes));
	assert.equal(document.version, 2);

	const fromMemory = database();
	await restoreDatabaseRecords(d1(fromMemory), bytes.buffer, { bucket: memoryBucket() });
	const expected = contents(fromMemory);

	const { bucket, opened } = streamingBucket();
	await bucket.put("backups/one.json", bytes);
	const streamed = database();
	// An installation with different data, which the restore replaces.
	streamed.prepare("UPDATE messages SET subject = 'Changed here' WHERE id = 'msg1'").run();
	streamed.prepare("UPDATE contacts SET email = 'renamed@example.org' WHERE id = 'c1'").run();
	streamed.prepare("UPDATE users SET name = 'Changed here' WHERE id = 'u2'").run();
	assert.notDeepEqual(contents(streamed).users, expected.users);

	const result = await restoreStoredBackup({ DB: d1(streamed), BUCKET: bucket }, "backups/one.json", {});
	assert.match(result.safetyBackupKey, /pre-restore\//);
	assert.deepEqual(contents(streamed), expected);
	// Counted, checked and inserted: three reads, none of which held the document.
	assert.equal(opened.get("backups/one.json"), 3);
});

test("a damaged backup in storage is refused before anything is deleted", async () => {
	const source = database();
	seed(source);
	const whole = new TextDecoder().decode(new Uint8Array(await backup.exportDatabaseRecords(d1(source))));
	for (const [name, text, message] of [
		["truncated", whole.slice(0, Math.floor(whole.length / 2)), /not a valid Mailflare backup/],
		["corrupt record", whole.replace('"email":"friend@example.org"', '"email":{"nested":true}'), /invalid contacts record/],
		["older format", whole.replace('"version":2', '"version":1'), /older format/],
	]) {
		const { bucket } = streamingBucket();
		await bucket.put(`backups/${name}.json`, new TextEncoder().encode(text));
		const target = database();
		seed(target);
		const before = contents(target);
		const writes = bucket.puts.length;
		await assert.rejects(restoreStoredBackup({ DB: d1(target), BUCKET: bucket }, `backups/${name}.json`, {}), message, name);
		assert.deepEqual(contents(target), before, `${name}: nothing changed`);
		assert.equal(bucket.puts.length, writes, `${name}: no safety copy was needed`);
	}
});

test("the installation can keep its own plugin states, and the preview of a stored backup leads to its restore", async () => {
	const source = database();
	seed(source);
	const bytes = new Uint8Array(await backup.exportDatabaseRecords(d1(source)));
	const { bucket } = streamingBucket();
	await bucket.put("backups/two.json", bytes);

	const target = database();
	seed(target);
	target.prepare("UPDATE plugin_states SET enabled = 0 WHERE plugin_id = 'app-drive'").run();
	target.prepare("INSERT INTO plugin_states (plugin_id, enabled, updated_at) VALUES ('app-calls', 1, 1)").run();
	target.prepare("DELETE FROM messages WHERE id = 'msg2'").run();
	target.prepare("INSERT INTO backups (id, status, trigger, r2_key, created_at) VALUES ('backup-1', 'completed', 'manual', 'backups/two.json', 1)").run();
	const env = { DB: d1(target), BUCKET: bucket };

	assert.equal(await previewStoredBackup(env, "missing"), null);
	const preview = await previewStoredBackup(env, "backup-1");
	assert.ok(preview.token, "the preview carries the token the restore checks");
	assert.ok(Array.isArray(preview.conflicts), "the preview lists what needs a decision");

	// Without the token of the current preview, nothing is restored.
	await assert.rejects(restoreStoredWithChoices(env, "backup-1", { token: "stale" }), /changed since the preview|Choose an option/);
	const done = await restoreStoredWithChoices(env, "backup-1", { token: preview.token, useBackupStates: [] });
	assert.match(done.safetyBackupKey, /pre-restore\//);
	assert.equal(target.prepare("SELECT count(*) AS n FROM messages").get().n, 3, "the backup's messages are back");
	assert.deepEqual(target.prepare("SELECT plugin_id, enabled FROM plugin_states ORDER BY plugin_id").all(), [
		{ plugin_id: "app-calls", enabled: 1 },
		{ plugin_id: "app-drive", enabled: 0 },
	], "this installation's own states were kept");

	// The restore replaced the installation's own records too, so the backup is no longer listed.
	await assert.rejects(restoreStoredWithChoices(env, "backup-1", { token: preview.token }), /Backup not found/);
});
