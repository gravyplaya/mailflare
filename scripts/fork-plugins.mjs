#!/usr/bin/env node
/**
 * This fork's changes to the apps upstream ships from their own repositories.
 *
 * Upstream downloads each app at its pinned release into `packages/plugin-<id>` (scripts/fetch-plugins.mjs), so a
 * change this fork makes to one of those apps cannot live in its folder. It lives here instead and is put back after
 * every download, before the resolver reads the apps:
 *
 * - `fork/patches/plugin-<id>/*.patch` is applied to `packages/plugin-<id>` in name order. A patch that does not
 *   apply stops the build: the app's release changed what the patch touches, so the change is ported to the new
 *   release and the patch refreshed (docs/this-fork.md). A patch that is already applied is left alone, so running
 *   this twice is safe.
 * - The apps' `0000_baseline.sql` files are regenerated from this fork's core migrations, because the fork adds
 *   columns to tables the Calendar and Email apps own. Upstream's own test compares the two
 *   (tests/plugin-migrations.test.mjs), and after "Remove data" the baseline is what recreates the tables.
 *
 * The fork's own plugins (app-gatekeeper, app-calendar-sync) are kept in this repository under `packages/` and are
 * not downloaded: fetch-plugins.mjs leaves a folder whose package.json already has the pinned version.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const patches = join(root, "fork", "patches");

/**
 * Runs `git apply` with `args` on one patch: null when it succeeds, git's complaint when it does not.
 *
 * It runs from the repository root, with `--directory` naming the plugin's folder. Run from inside that folder
 * instead, `git apply` silently ignores every path that does not start with the folder's name, so it reports
 * success without touching a file.
 */
function apply(args, file, plugin) {
	try {
		execFileSync("git", ["apply", ...args, "--directory", `packages/${plugin}`, file], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
		return null;
	} catch (error) {
		return String(error.stderr).trim();
	}
}

for (const plugin of existsSync(patches) ? readdirSync(patches).sort() : []) {
	if (!/^plugin-[a-z0-9-]+$/.test(plugin)) throw new Error(`fork/patches/${plugin}: name a patch folder after the plugin it changes, plugin-<id>`);
	const folder = join(root, "packages", plugin);
	if (!existsSync(join(folder, "package.json"))) {
		// Not in this build (not listed in mailflare.config.json): there is nothing to change.
		console.warn(`${plugin} is not in this build, so its patches were not applied`);
		continue;
	}
	for (const name of readdirSync(join(patches, plugin)).filter((file) => file.endsWith(".patch")).sort()) {
		const file = join(patches, plugin, name);
		if (apply(["--reverse", "--check"], file, plugin) === null) {
			console.log(`${plugin}: ${name} is already applied`);
			continue;
		}
		const why = apply(["--check"], file, plugin);
		if (why !== null) {
			const { version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
			throw new Error(`fork/patches/${plugin}/${name} does not apply to ${plugin} ${version}.
The app's release changed what this patch touches: port the fork's change to that release, then refresh the patch (docs/this-fork.md).
${why}`);
		}
		apply([], file, plugin);
		console.log(`${plugin}: applied ${name}`);
	}
}

// The baselines follow from the core migrations, patches or not.
execFileSync(process.execPath, [join(root, "scripts", "generate-app-baselines.mjs")], { cwd: root, stdio: "inherit" });
