import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

// This fork keeps a pending second-factor secret across enrolment attempts, so an authenticator entry the user already
// added keeps working when they prove their identity again.
const { app, newDatabase } = await loadApp("two-step-enrollment", `
	export { beginMfaEnrollment, confirmMfaEnrollment, totpFailureCode } from "./src/lib/auth/mfa.ts";
	export { totp, totpCounter } from "./src/lib/auth/totp.ts";
`);

const T0 = 1_800_000_030_000; // start of a 30 s step
const SECRET = "JBSWY3DPEHPK3PXP";
const seed = (totpSecret) =>
	`INSERT INTO users (id, email, password_hash, name, role, totp_secret, totp_enabled, created_at) VALUES ('u1', 'u1@example.com', 'hash', 'U', 'user', ${totpSecret ? `'${totpSecret}'` : "NULL"}, 0, 1);`;
const storedSecret = (sqlite) => sqlite.prepare("SELECT totp_secret AS s FROM users WHERE id = 'u1'").get().s;
const at = (t, ms) => t.mock.method(Date, "now", () => ms);

test("a second enrolment attempt reuses the pending secret", async (t) => {
	const { env, sqlite } = await newDatabase(t, seed(null));
	const first = await app.beginMfaEnrollment(env, { id: "u1", email: "u1@example.com", totpSecret: null, totpEnabled: false });
	assert.equal(storedSecret(sqlite), first.secret);

	// The caller reads the account again before the second attempt, so it passes the stored secret.
	const second = await app.beginMfaEnrollment(env, { id: "u1", email: "u1@example.com", totpSecret: storedSecret(sqlite), totpEnabled: false });
	assert.equal(second.secret, first.secret);
	assert.equal(second.otpauthUrl, first.otpauthUrl);
	assert.equal(second.qrSvg, first.qrSvg);
});

test("the code from the first attempt confirms the second", async (t) => {
	const { env, sqlite } = await newDatabase(t, seed(null));
	at(t, T0);
	const first = await app.beginMfaEnrollment(env, { id: "u1", email: "u1@example.com", totpSecret: null, totpEnabled: false });
	// A code computed before the user proves their identity again, as an authenticator would have stored it.
	const code = await app.totp(first.secret, T0);
	const pending = { id: "u1", totpSecret: first.secret, totpEnabled: false };
	await app.beginMfaEnrollment(env, { ...pending, email: "u1@example.com" });
	assert.equal(storedSecret(sqlite), first.secret);
	assert.equal((await app.confirmMfaEnrollment(env, pending, code)).ok, true);
});

test("a wrong code and a device clock that is minutes off are told apart", async (t) => {
	const { env } = await newDatabase(t, seed(SECRET));
	at(t, T0);
	const user = { totpSecret: SECRET };
	const wrong = (await app.totp(SECRET, T0)) === "000000" ? "000001" : "000000";
	assert.equal(await app.totpFailureCode(user, wrong), "code_mismatch");
	assert.equal(await app.totpFailureCode(user, await app.totp(SECRET, T0 - 3 * 30_000)), "code_skew", "three steps in the past");
	assert.equal(await app.totpFailureCode(user, await app.totp(SECRET, T0 + 4 * 30_000)), "code_skew", "four steps ahead");
	assert.equal(await app.totpFailureCode(user, await app.totp(SECRET, T0 + 5 * 30_000)), "code_mismatch", "too far off to be a clock");
	assert.equal(await app.totpFailureCode({ totpSecret: null }, await app.totp(SECRET, T0 - 3 * 30_000)), "code_mismatch");
});

test("the sign-in and confirm routes answer with the clock-skew code, and every catalog translates it", () => {
	const verify = readFileSync(new URL("../src/app/api/auth/mfa/verify/route.ts", import.meta.url), "utf8");
	const confirm = readFileSync(new URL("../src/app/api/settings/mfa/confirm/route.ts", import.meta.url), "utf8");
	assert.match(verify, /totpFailureCode\(user, parsed\.data\.code\)/);
	assert.match(confirm, /totpFailureCode\(auth\.user, parsed\.data\.code\)/);
	const codes = readFileSync(new URL("../src/lib/auth/error-codes.ts", import.meta.url), "utf8");
	assert.match(codes, /\| "code_skew"/);
	const messages = readFileSync(new URL("../src/lib/auth/error-messages.ts", import.meta.url), "utf8");
	assert.match(messages, /code_skew: "authError\.codeSkew"/);
	const catalogs = ["../src/lib/i18n/en.json", ...readdirSync(new URL("../public/locales/", import.meta.url)).filter((file) => file.endsWith(".json")).map((file) => `../public/locales/${file}`)];
	for (const catalog of catalogs) assert.ok("authError.codeSkew" in JSON.parse(readFileSync(new URL(catalog, import.meta.url), "utf8")), catalog);
});
