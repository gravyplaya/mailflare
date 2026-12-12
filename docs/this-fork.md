# This fork

This repository is a fork of [Mailflare](https://github.com/hieunc229/mailflare) with a few additions of its own. It tracks upstream releases: each upgrade starts from the upstream tag and brings the additions over, so that the difference to upstream stays small and visible. This page lists what the fork adds, where each piece lives, and what an upgrade of this fork has to know.

To see everything that differs from the upstream release it is based on, compare with the tag:

```bash
git diff v0.6.0...HEAD --stat
```

## What the fork adds

| Addition | Where | How it reaches upstream code |
| --- | --- | --- |
| Google Calendar sync (through Composio) | `packages/plugin-app-calendar-sync` | Calendar offers a `calendar.sync.v1` service and tells a `calendar-sync.v1` provider about events changed in the web editor |
| Gatekeeper list | `packages/plugin-app-gatekeeper` | The `message:afterReceive` event carries the sender's first-time status and the owning account |
| Streaming restore of a stored backup | `src/lib/backups/restore-stream.ts` | A stored backup is read as a stream; the restore plan and inserts are shared with a restore from a file |
| AI spam signal (Cloudflare Clef) | `src/lib/spam/analyzers/ai.ts` | One more signal in the spam score, switched per account |
| Pasted and dropped images in the composer | `src/components/compose/`, the Email app's draft attachment routes | A draft can hold inline attachments |
| Two-step sign-in keeps a pending secret | `src/lib/auth/mfa.ts`, `src/lib/auth/totp.ts` | Enrolment reuses a stored, unconfirmed secret |

Both plugins arrive switched off. An administrator turns them on under **Admin → Plugins**.

## Migrations

The fork ships every migration upstream ships, plus a few of its own. A database records migrations by file name and refuses a name it does not know, so these files keep their names for good, even where a feature was dropped and its columns are no longer used.

| Dialect | Fork migrations | Note |
| --- | --- | --- |
| SQLite (D1) | `0051`–`0056`, `0084_add_follow_ups`, `0900_gatekeeper` | `0051`–`0056` and `0084` share their numbers with upstream migrations of other names |
| PostgreSQL | `0008_talented_jack_flag`, `0090_gatekeeper` | |
| MySQL | `0008_large_namor`, `0090_gatekeeper` | |

New fork migrations take numbers well above upstream's next ones (`0900` for SQLite, `0090` for PostgreSQL and MySQL), so they do not collide with what upstream adds later.

Tables the fork adds belong to exactly one backup group (see the backup table lists in `src/lib/backups/`).

## Upgrading this fork to a new upstream release

1. Start a branch at the new upstream tag, not from the fork's previous branch.
2. Bring each addition over on its own, as one commit: cherry-pick where it applies, port by hand where upstream rewrote the file. The plugins under `packages/plugin-app-*` usually carry over unchanged, as long as upstream kept the services and events they use.
3. Add the fork's migration files unchanged, fix the two migration journals, and run `npm run db:bundle`.
4. Check a fresh database and an upgrade from the previous fork schema on all three dialects.
5. Merge the result into `main` as a merge that keeps the history (take the rebuilt tree as the merge result), so the pull request shows the additions and not the conflicts.

## Deployment settings

`wrangler.jsonc` holds this fork's Cloudflare resources: the production database, the storage bucket and the preview resources. `GITHUB_UPDATE_REPO` names the repository a dashboard update deploys from, as `owner/repository`.
