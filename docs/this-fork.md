# This fork

This repository is a fork of [Mailflare](https://github.com/coworkinc/mailflare) with a few additions of its own. It tracks upstream releases: each upgrade starts from the upstream release and brings the additions over, so that the difference to upstream stays small and visible. This page lists what the fork adds, where each piece lives, and what an upgrade of this fork has to know.

To see everything that differs from the upstream release it is based on, compare with the tag:

```bash
git diff v0.6.5...HEAD --stat
```

The fork is built on upstream's `main` as it was right after the `v0.6.5` release, which is the tag plus three commits that move plugin versions and repair two tests. The comparison shows those three commits too.

## What the fork adds

| Addition | Where | How it reaches upstream code |
| --- | --- | --- |
| Google Calendar sync (through Composio) | `packages/plugin-app-calendar-sync`, `fork/patches/plugin-app-calendar/calendar-sync.patch` | Calendar offers a `calendar.sync.v1` service and tells a `calendar-sync.v1` provider about events changed in the web editor |
| Gatekeeper list | `packages/plugin-app-gatekeeper` | The `message:afterReceive` event carries the sender's first-time status and the owning account |
| Streaming restore of a stored backup | `src/lib/backups/restore-stream.ts` | A stored backup is read as a stream; the restore plan and inserts are shared with a restore from a file |
| AI spam signal (Cloudflare Clef) | `src/lib/spam/analyzers/ai.ts` | One more signal in the spam score, switched per account |
| Pasted and dropped images in the composer | `src/components/compose/`, `fork/patches/plugin-app-email/inline-images.patch` | A draft can hold inline attachments |
| Folder/label views span archived and imported mail | `src/lib/labels/`, `src/lib/import/`, `src/hooks/utils.ts`, `fork/patches/plugin-app-email/label-views.patch` | Web and JMAP folder/label views, counts, and `mailboxIds` include non-trash/non-spam/non-draft mail (including archived IMAP folders and legacy `folder_id` rows), label mutations emit JMAP changes, and Settings → Import files custom folders as archived + labelled |
| Two-step sign-in keeps a pending secret | `src/lib/auth/mfa.ts`, `src/lib/auth/totp.ts` | Enrolment reuses a stored, unconfirmed secret |
| IMAP mail connector | `mailflare.config.json` | The connector is in the plugin list, so the build includes it |

Both plugins are on like every other app, until an administrator switches one off under **Admin → Updates**, on the Installed tab. On 0.6.0 they arrived switched off; upstream has since removed that setting, and the fork follows upstream.

## Apps that upstream ships from their own repositories

Since Mailflare 0.6.1 every app and plugin lives in its own repository. The build downloads each one, at the version `mailflare.config.json` names, into `packages/`, and that folder is not part of the Mailflare repository. Three things follow for this fork.

**The fork's own plugins stay in this repository.** `packages/plugin-app-calendar-sync` and `packages/plugin-app-gatekeeper` are committed here; `.gitignore` and `.dockerignore` name them as exceptions to the downloaded plugins. The download leaves a folder alone whose `package.json` already has the pinned version, so they are never fetched. The Dockerfile copies them in before the download runs.

Each carries its icon as an `icon.png`, as upstream's apps do since they are shown from the Launcher: the shield with a check and the calendar with a plus the fork had used as named icons, drawn in the green and blue of the design system's palette. They are plainer than upstream's glossy icons and can be replaced by dropping other files of that name into the two folders.

**A change inside a downloaded app is kept as a patch.** The sync needs a service and a change notification inside Calendar, and inline images need three changes inside Email. Each is a patch under `fork/patches/plugin-<id>/`, and `scripts/fork-plugins.mjs` applies the patches to the downloaded app after every download and before the resolver reads it. The step runs as part of `npm run db:bundle`, which the dev, build and test commands all run first. A patch that is already applied is left alone.

When an app's release changes what a patch touches, the build stops and names the patch and the app's version. Port the fork's change to the new release, then refresh the patch: make the change in the downloaded folder, and store the difference from the untouched download as the new patch file.

**The app baselines follow the fork's migrations.** The fork adds columns to `calendar_events` and `messages`, tables the Calendar and Email apps own. Each app ships a `0000_baseline.sql` that recreates its tables after "Remove data", so the same step regenerates those baselines from the fork's core migrations, with upstream's own `scripts/generate-app-baselines.mjs`. Upstream's test suite compares the two.

## Migrations

The fork ships every migration upstream ships, plus a few of its own. A database records migrations by file name and refuses a name it does not know, so these files keep their names for good, even where a feature was dropped and its columns are no longer used.

| Dialect | Fork migrations | Note |
| --- | --- | --- |
| SQLite (D1) | `0051`–`0056`, `0084_add_follow_ups`, `0900_gatekeeper` | `0051`–`0056` and `0084` share their numbers with upstream migrations of other names; the bundle lists them in file name order |
| PostgreSQL | `0008_talented_jack_flag`, `0090_gatekeeper` | The journal lists both after upstream's entries |
| MySQL | `0008_large_namor`, `0090_gatekeeper` | The journal lists both after upstream's entries |

New fork migrations take numbers well above upstream's next ones (`0900` for SQLite, `0090` for PostgreSQL and MySQL), so they do not collide with what upstream adds later.

Tables the fork adds belong to exactly one backup group (see the backup table lists in `src/lib/backups/`).

## Upgrading this fork to a new upstream release

1. Start a branch at the new upstream tag, not from the fork's previous branch. When upstream's `main` holds only the commits that follow the release and do nothing but move plugin versions and repair tests, start from there, as the upgrade to 0.6.5 did.
2. Bring each addition over on its own, as one commit: cherry-pick where it applies, port by hand where upstream rewrote a file. The fork's own plugins under `packages/plugin-app-*` usually carry over unchanged, as long as upstream kept the services and events they use.
3. Check the patches under `fork/patches/` against the plugin versions the new release pins. `npm run db:bundle` stops at a patch that no longer applies; see above for refreshing one.
4. Add the fork's migration files unchanged, put the fork's entries after upstream's last entry in the PostgreSQL and MySQL journals, and run `npm run db:bundle` to rebuild the bundles.
5. Check a fresh database and an upgrade from the previous fork schema on all three dialects.
6. Merge the result into `main` as a merge that keeps the history (take the rebuilt tree as the merge result), so the pull request shows the additions and not the conflicts.

## Deployment settings

`wrangler.jsonc` holds this fork's Cloudflare resources: the production database, the storage bucket and the preview resources. `GITHUB_UPDATE_REPO` names the repository a dashboard update deploys from, as `owner/repository`.

`UPDATE_SOURCE_REPOSITORY` names the repository the dashboard looks to for a newer Mailflare. Upstream's dashboard compares with upstream's releases, and the update workflow it starts replaces the repository's whole tree with that release, keeping only `mailflare.config.json`. Taken from upstream, such an update would replace this fork. So the fork's dashboard looks to the fork's own repository (`gravyplaya/mailflare`): it offers the fork's releases, and offers nothing while the fork has none. Upgrades of this fork are made as described above, not through the dashboard.

The repository carries the same name as a GitHub Actions variable, also `UPDATE_SOURCE_REPOSITORY`, because the update workflow reads it from there. The two are kept equal. The variable is set on GitHub, under the repository's Actions variables; it is not part of this repository.

## Plugin changes from the dashboard

The dashboard's **Admin → Updates** screen starts this repository's `plugin-update.yml` workflow to install, update or remove plugins. Upstream's workflow commits the new plugin list to `main` and pushes, and that push is what deploys. This repository accepts changes to `main` only through pull requests, so the fork's workflow commits the change to the branch `mailflare-plugin-update` and opens a pull request from it. **Merging that pull request is what deploys.** Cloudflare builds the pull request as a preview first, which also tries the fork's patches against the plugins' new releases.

A later request replaces that branch, so only one change is ever waiting, and its pull request is the latest request. A request that leaves the list as it already is removes the branch instead, which closes the waiting pull request. That is what the dashboard's **Undo this change** sends.

Two things follow for the dashboard. It shows **Deploying** from the save until a new build is live, and it does not accept another save during the first fifteen minutes; after fifteen minutes without a deploy it offers to undo the change. Ignore that offer while the pull request is still open: nothing is deployed until it is merged. The pull request is opened with the workflow's own token, which the workflow grants that permission; `MAILFLARE_UPDATE_TOKEN` is used to check out and push, as upstream's workflow uses it.
