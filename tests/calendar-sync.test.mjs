import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { eq as coreEq } from "drizzle-orm";

/* The Google Calendar sync plugin against a real database, through the same host core uses; Google answers through a mocked Composio. */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-calendar-sync-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export * as host from "./src/lib/plugins/host.ts";
			export { getService } from "./src/lib/apps/registers.ts";
			export { applyPendingMigrations } from "./src/lib/migrations/service.ts";
			export { applyPluginMigrations } from "./src/lib/plugins/migrations.ts";
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { getDb } from "./src/db/index.ts";
			export * as schema from "./src/db/schema/index.ts";
			export { runGoogleCalendarSync } from "./packages/plugin-app-calendar-sync/src/lib/sync.ts";
			export { calendarSyncConsumer } from "./packages/plugin-app-calendar-sync/src/lib/push.ts";
			export * as links from "./packages/plugin-app-calendar-sync/src/lib/links.ts";
		`,
		resolveDir: root,
		sourcefile: "calendar-sync-entry.ts",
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

const EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const day = 24 * 60 * 60_000;
const at = (offsetDays, hour = 9) => new Date(Date.now() + offsetDays * day).toISOString().slice(0, 10) + `T${String(hour).padStart(2, "0")}:00:00Z`;
const googleEvent = (id, extra = {}) => ({ id, summary: `Event ${id}`, start: { dateTime: at(1) }, end: { dateTime: at(1, 10) }, ...extra });

/** Replaces the network: every request must be one the test expected, and the answer is what Google would have sent. */
function mockGoogle(answers) {
	const calls = [];
	globalThis.fetch = async (url, init = {}) => {
		const body = init.body ? JSON.parse(init.body) : null;
		calls.push({ url: String(url), method: init.method, body });
		if (!String(url).endsWith("/api/v3.1/tools/execute/proxy")) return new Response("{}", { status: 404 });
		const incremental = body.parameters?.some((parameter) => parameter.name === "syncToken");
		const key = `${body.method} ${body.endpoint}${incremental ? " (incremental)" : ""}`;
		if (!(key in answers)) return new Response(JSON.stringify({ error: { message: `unexpected request: ${key}` } }), { status: 500 });
		return new Response(JSON.stringify({ data: answers[key] }), { status: 200, headers: { "content-type": "application/json" } });
	};
	return calls;
}

async function setup(t) {
	const database = new core.SqliteDatabase(join(outDir, `sync-${Math.random()}.sqlite`));
	t.after(() => database.db.close());
	await core.applyPendingMigrations(database);
	// The app arrives off; switching it on runs its own migrations.
	await core.applyPluginMigrations(database, "sqlite", { includeDisabled: true });
	const db = core.getDb({ DB: database });
	await db.insert(core.schema.users).values({ id: "owner", email: "owner@example.com", passwordHash: "x", name: "Owner", role: "admin" });
	await db.insert(core.schema.pluginStates).values({ pluginId: "app-calendar-sync", enabled: true, updatedAt: new Date() });
	await db.insert(core.schema.linkedCalendars).values({ id: "link", userId: "owner", connectedAccountId: "acct", calendarId: "primary", calendarSummary: "Work" });
	return { env: { DB: database, COMPOSIO_API_KEY: "key" }, db };
}

test("a first sync copies Google's events and keeps a cursor; a later one applies only the changes", async (t) => {
	const { env, db } = await setup(t);
	const calls = mockGoogle({
		[`GET ${EVENTS}`]: { items: [googleEvent("g1", { iCalUID: "uid-1" }), googleEvent("g2")], nextSyncToken: "cursor-1" },
		[`GET ${EVENTS} (incremental)`]: { items: [{ ...googleEvent("g1"), summary: "Renamed" }, { ...googleEvent("g2"), status: "cancelled" }], nextSyncToken: "cursor-2" },
	});

	const first = await core.runGoogleCalendarSync(env);
	assert.deepEqual(first, [{ calendarId: "primary", imported: 2, updated: 0, removed: 0 }]);
	let stored = await db.select().from(core.schema.calendarEvents).all();
	assert.deepEqual(stored.map((event) => [event.externalRef, event.source, event.sourceLabel, event.icalUid]).sort(), [["google:acct:g1", "google", "Work", "uid-1"], ["google:acct:g2", "google", "Work", null]]);
	assert.equal((await db.select().from(core.schema.linkedCalendars).all())[0].syncToken, "cursor-1");

	const second = await core.runGoogleCalendarSync(env);
	assert.deepEqual(second, [{ calendarId: "primary", imported: 0, updated: 1, removed: 1 }]);
	stored = await db.select().from(core.schema.calendarEvents).all();
	assert.deepEqual(stored.map((event) => [event.externalRef, event.title]), [["google:acct:g1", "Renamed"]]);
	assert.equal((await db.select().from(core.schema.linkedCalendars).all())[0].syncToken, "cursor-2");
	assert.equal(calls.filter((call) => call.body.parameters.some((parameter) => parameter.name === "syncToken" && parameter.value === "cursor-1")).length, 1);
});

test("a cancelled occurrence of a repeating Google event is excluded, and the series stays", async (t) => {
	const { env, db } = await setup(t);
	const occurrenceStart = at(2);
	const instanceId = `gm_${occurrenceStart.replace(/[-:]/g, "")}`;
	mockGoogle({
		[`GET ${EVENTS}`]: { items: [googleEvent("gm", { recurrence: ["RRULE:FREQ=DAILY"] })], nextSyncToken: "c1" },
		[`GET ${EVENTS} (incremental)`]: { items: [{ id: instanceId, recurringEventId: "gm", status: "cancelled", start: { dateTime: occurrenceStart }, end: { dateTime: occurrenceStart } }], nextSyncToken: "c2" },
	});
	await core.runGoogleCalendarSync(env);
	const [series] = await db.select().from(core.schema.calendarEvents).all();
	assert.equal(series.repeat, "daily");
	await core.runGoogleCalendarSync(env);
	const [afterCancellation] = await db.select().from(core.schema.calendarEvents).all();
	assert.equal(afterCancellation.id, series.id, "the series is kept");
	assert.deepEqual(JSON.parse(afterCancellation.excludedOccurrences), [Date.parse(occurrenceStart)]);
});

test("a meeting that is already here as an accepted invitation gets the Google copy linked instead of a second event", async (t) => {
	const { env, db } = await setup(t);
	await db.insert(core.schema.calendarEvents).values({ id: "invite", userId: "owner", title: "Accepted invite", icalUid: "same-meeting", startsAt: new Date(at(3)), endsAt: new Date(at(3, 10)) });
	mockGoogle({ [`GET ${EVENTS}`]: { items: [googleEvent("g9", { iCalUID: "same-meeting" })], nextSyncToken: "c1" } });
	assert.deepEqual(await core.runGoogleCalendarSync(env), [{ calendarId: "primary", imported: 0, updated: 1, removed: 0 }]);
	const rows = await db.select().from(core.schema.calendarEvents).all();
	assert.deepEqual(rows.map((event) => [event.id, event.externalRef]), [["invite", "google:acct:g9"]]);
});

test("an event made in Mailflare goes to Google only when the account chose a calendar for new events, and is then linked", async (t) => {
	const { env, db } = await setup(t);
	const local = { id: "local", userId: "owner", externalRef: null, title: "Lunch", description: "", location: "", startsAt: new Date(at(4)), endsAt: new Date(at(4, 11)), repeat: "none", repeatDays: "[]", repeatUntil: null, timeZone: "Europe/Zurich" };
	await db.insert(core.schema.calendarEvents).values(local);
	const calls = mockGoogle({ [`POST ${EVENTS}`]: { id: "g-new" } });

	const consumer = await core.getService(env, "calendar-sync.v1");
	assert.ok(consumer, "the plugin is on");
	await consumer.eventChanged(env, { action: "created", event: local });
	assert.equal(calls.length, 0, "no calendar chosen: nothing is sent");

	await core.links.setSyncTarget(env, "owner", "link");
	await consumer.eventChanged(env, { action: "created", event: local });
	assert.equal(calls.length, 1);
	assert.equal(calls[0].body.method, "POST");
	assert.deepEqual(calls[0].body.body, { summary: "Lunch", description: "", location: "", start: { dateTime: local.startsAt.toISOString(), timeZone: "Europe/Zurich" }, end: { dateTime: local.endsAt.toISOString(), timeZone: "Europe/Zurich" } });
	const [linked] = await db.select().from(core.schema.calendarEvents).where(coreEq(core.schema.calendarEvents.id, "local")).all();
	assert.deepEqual([linked.externalRef, linked.source, linked.sourceLabel], ["google:acct:g-new", "google", "Work"]);

	await core.links.setSyncTarget(env, "owner", null);
	assert.equal(await core.links.findSyncTarget(env, "owner"), null);
});

test("an edit or a removal of a synced event in Mailflare is passed on to Google; other events are not", async (t) => {
	const { env } = await setup(t);
	const synced = { id: "e1", userId: "owner", externalRef: "google:acct:g1", title: "Moved", description: "", location: "", startsAt: new Date(at(5)), endsAt: new Date(at(5, 10)), repeat: "none", repeatDays: "[]", repeatUntil: null, timeZone: null };
	const own = { ...synced, id: "e2", externalRef: null };
	const calls = mockGoogle({ [`PATCH ${EVENTS}/g1`]: {}, [`DELETE ${EVENTS}/g1`]: {} });
	const consumer = await core.getService(env, "calendar-sync.v1");
	await consumer.eventChanged(env, { action: "updated", event: own });
	assert.equal(calls.length, 0);
	await consumer.eventChanged(env, { action: "updated", event: synced });
	await consumer.eventChanged(env, { action: "deleted", event: synced });
	assert.deepEqual(calls.map((call) => call.body.method), ["PATCH", "DELETE"]);
});

test("a failure on Google's side is kept on the linked calendar and never blocks the change", async (t) => {
	const { env, db } = await setup(t);
	mockGoogle({});
	const consumer = await core.getService(env, "calendar-sync.v1");
	await consumer.eventChanged(env, { action: "deleted", event: { id: "x", userId: "owner", externalRef: "google:acct:gone", title: "Gone", description: "", location: "", startsAt: new Date(), endsAt: new Date(), repeat: "none", repeatDays: "[]", repeatUntil: null, timeZone: null } });
	const [link] = await db.select().from(core.schema.linkedCalendars).all();
	assert.match(link.lastError, /unexpected request/);
});

test("without the plugin switched on Calendar finds no sync provider, and without a Composio key nothing is sent", async (t) => {
	const { env, db } = await setup(t);
	// An app with no saved choice counts as on, so switch it off the way Admin does.
	await db.insert(core.schema.pluginStates).values({ pluginId: "app-calendar-sync", enabled: false, updatedAt: new Date() }).onConflictDoUpdate({ target: core.schema.pluginStates.pluginId, set: { enabled: false } });
	const calls = mockGoogle({});
	assert.equal(await core.getService(env, "calendar-sync.v1"), null, "Calendar finds no sync provider to tell about changes");
	// The sync job itself is only started for an app that is on; without a Composio key it would do nothing anyway.
	assert.deepEqual(await core.runGoogleCalendarSync({ DB: env.DB }), []);
	assert.equal(calls.length, 0);
});
