import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

/*
 * The dashboard's Mailflare update looks to the repository UPDATE_SOURCE_REPOSITORY names, and to upstream's only
 * when it is unset. This fork names its own repository, so the dashboard offers the fork's releases and never
 * upstream's: an update taken from upstream would replace the fork.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-update-source-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
await build({
	stdin: { contents: 'export { getUpdateStatus, updateSourceRepository } from "./src/app/api/admin/update/utils.ts";', resolveDir: root, loader: "ts" },
	outfile: join(outDir, "update.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	logLevel: "silent",
	alias: { "@": join(root, "src"), "next/headers": "next/headers.js", "next/server": "next/server.js", "cloudflare:workers": "./server/runtime/cloudflare-workers.ts" },
});
const { getUpdateStatus, updateSourceRepository } = await import(pathToFileURL(join(outDir, "update.mjs")).href);

const UPSTREAM = "https://api.github.com/repos/coworkinc/mailflare/releases/latest";
const FORK = "https://api.github.com/repos/gravyplaya/mailflare/releases/latest";
const configured = { GITHUB_UPDATE_TOKEN: "test-token", GITHUB_UPDATE_REPO: "gravyplaya/mailflare" };

/** What the dashboard reports for `env` when GitHub answers each address with the release the map gives it. */
async function statusWith(latestReleaseByAddress, env) {
	const asked = [];
	const realFetch = globalThis.fetch;
	globalThis.fetch = async (url) => {
		const address = String(url);
		asked.push(address);
		return new Response(JSON.stringify({ tag_name: latestReleaseByAddress[address] }), { status: 200, headers: { "Content-Type": "application/json" } });
	};
	// The GitHub request reads its token from the runtime's environment, as it does in the application.
	globalThis.__mailflareNodeEnv = configured;
	try {
		return { asked, status: await getUpdateStatus(env) };
	} finally {
		globalThis.fetch = realFetch;
		delete globalThis.__mailflareNodeEnv;
	}
}

test("without UPDATE_SOURCE_REPOSITORY the dashboard looks to upstream, as Mailflare does", async () => {
	const { asked, status } = await statusWith({ [UPSTREAM]: "v0.6.6" }, configured);
	assert.deepEqual(asked, [UPSTREAM]);
	assert.equal(status.repository, "coworkinc/mailflare");
	assert.equal(status.available, true, "a newer upstream release is offered");
});

test("with UPDATE_SOURCE_REPOSITORY the dashboard asks that repository and reports it", async () => {
	const { asked, status } = await statusWith({ [FORK]: "v0.6.6" }, { ...configured, UPDATE_SOURCE_REPOSITORY: "gravyplaya/mailflare" });
	assert.deepEqual(asked, [FORK]);
	assert.equal(status.repository, "gravyplaya/mailflare");
	assert.equal(status.available, true, "a newer release of the fork is offered");
});

test("the fork's own latest release is not an update, although upstream has a newer one", async () => {
	const releases = { [FORK]: "v0.6.5", [UPSTREAM]: "v0.6.6" };
	const fork = await statusWith(releases, { ...configured, UPDATE_SOURCE_REPOSITORY: "gravyplaya/mailflare" });
	assert.equal(fork.status.available, false, "the fork is at its own latest release");
	assert.deepEqual(fork.asked, [FORK], "upstream is not asked");
	assert.equal((await statusWith(releases, configured)).status.available, true, "the same installation would have been offered upstream's release");
});

test("the name is trimmed, and a blank one means upstream", () => {
	assert.equal(updateSourceRepository({ UPDATE_SOURCE_REPOSITORY: "  gravyplaya/mailflare  " }), "gravyplaya/mailflare");
	assert.equal(updateSourceRepository({ UPDATE_SOURCE_REPOSITORY: "   " }), "coworkinc/mailflare");
	assert.equal(updateSourceRepository({}), "coworkinc/mailflare");
});
