import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * This repository accepts changes to main only through pull requests. The dashboard's plugin updater therefore offers
 * its change as a pull request, where upstream's workflow pushes to main.
 */

const workflow = readFileSync(new URL("../.github/workflows/plugin-update.yml", import.meta.url), "utf8");

test("the plugin updater never pushes to the branch it ran on, and never with force", () => {
	assert.ok(!/HEAD:\$\{GITHUB_REF_NAME\}/.test(workflow), "it does not push to main");
	assert.ok(!/--force|push -f|\+HEAD/.test(workflow));
});

test("the plugin updater offers the change as a pull request from one branch", () => {
	assert.match(workflow, /PLUGIN_UPDATE_BRANCH: mailflare-plugin-update/);
	assert.match(workflow, /git push origin "HEAD:refs\/heads\/\$\{PLUGIN_UPDATE_BRANCH\}"/);
	assert.match(workflow, /gh pr create --base "\$\{GITHUB_REF_NAME\}" --head "\$\{PLUGIN_UPDATE_BRANCH\}"/);
});

test("a request replaces the branch of the one before it, before it decides whether there is anything to commit", () => {
	const replace = workflow.indexOf('git push origin --delete "${PLUGIN_UPDATE_BRANCH}"');
	const unchanged = workflow.indexOf("git diff --cached --quiet");
	assert.ok(replace > 0 && unchanged > replace, "so a request that changes nothing closes the waiting pull request");
	assert.match(workflow.slice(unchanged, unchanged + 200), /already as requested/);
});

test("the pull request is opened with the workflow's own token, which the workflow grants permission to open pull requests", () => {
	assert.match(workflow, /pull-requests: write/);
	assert.match(workflow, /GH_TOKEN: \$\{\{ github\.token \}\}/);
	assert.match(workflow, /MAILFLARE_UPDATE_TOKEN/, "the update token still checks out and pushes");
});
