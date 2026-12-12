"use client";

import { useEffect, useState } from "react";
import { ExternalLink, RefreshCw, Trash2 } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { Alert, Button, EmptyState, List, ListRow, PageHeader, Panel, SectionHeading, Select, SettingRow, Spinner, confirmDestructive } from "@mailflare/plugin-sdk/host/design-system";
import type { CalendarSyncOverview, LinkedCalendar, SyncCounts } from "./page-types";
import { API, formatSyncTime, readAnswer } from "./page-utils";

const send = (path: string, method: "POST" | "PUT" | "DELETE", body?: unknown) =>
	authFetch(path ? `${API}/${path}` : API, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

/** Google Calendar sync for the signed-in account: link calendars, sync them now, and choose where new events go. */
export default function CalendarSyncPage() {
	const { t } = useLanguage();
	const [overview, setOverview] = useState<CalendarSyncOverview | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	const load = async () => {
		setOverview(await readAnswer<CalendarSyncOverview>(await authFetch(API), t("calendarSync.loadFailed")));
	};

	useEffect(() => {
		let active = true;
		void authFetch(API)
			.then((response) => readAnswer<CalendarSyncOverview>(response, t("calendarSync.loadFailed")))
			.then((next) => {
				if (active) setOverview(next);
			})
			.catch((cause: unknown) => {
				if (active) setError(cause instanceof Error ? cause.message : t("calendarSync.loadFailed"));
			});
		return () => {
			active = false;
		};
	}, [t]);

	/** Runs one action with the spinner in its button, and shows either its result or why it failed. */
	async function run(key: string, action: () => Promise<string | void>, after?: (overview: CalendarSyncOverview) => void) {
		setBusy(key);
		setError(null);
		setNotice(null);
		try {
			const message = await action();
			if (message) setNotice(message);
			if (!after) await load();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : t("calendarSync.actionFailed"));
		} finally {
			setBusy(null);
		}
	}

	function connect() {
		return run("connect", async () => {
			const link = await readAnswer<{ redirectUrl: string }>(await send("connect", "POST"), t("calendarSync.actionFailed"));
			// Google's consent page cannot call back into Mailflare, so the account comes back and asks for a check.
			window.open(link.redirectUrl, "_blank", "noopener,noreferrer");
			return t("calendarSync.connectHint");
		});
	}

	function checkConnected() {
		return run("check", async () => {
			const next = await readAnswer<{ registered: number; calendars: LinkedCalendar[] }>(await send("scan", "POST"), t("calendarSync.actionFailed"));
			setOverview((current) => ({ calendars: next.calendars, configured: current?.configured ?? true, targetId: current?.targetId ?? null }));
			return t("calendarSync.found", { count: next.registered });
		});
	}

	function syncNow(calendar: LinkedCalendar) {
		return run(`sync-${calendar.id}`, async () => {
			const counts = await readAnswer<SyncCounts>(await send("sync", "POST", { id: calendar.id }), t("calendarSync.actionFailed"));
			return t("calendarSync.synced", counts);
		});
	}

	async function remove(calendar: LinkedCalendar) {
		if (!(await confirmDestructive(t("calendarSync.removeConfirm")))) return;
		await run(`remove-${calendar.id}`, async () => {
			await readAnswer<{ ok: true }>(await send(encodeURIComponent(calendar.id), "DELETE"), t("calendarSync.actionFailed"));
		});
	}

	function chooseTarget(linkedCalendarId: string) {
		return run("target", async () => {
			await readAnswer<{ ok: true }>(await send("", "PUT", { linkedCalendarId: linkedCalendarId || null }), t("calendarSync.actionFailed"));
		});
	}

	const calendars = overview?.calendars ?? [];
	const targetId = overview?.targetId ?? "";

	return (
		<div className="mx-auto w-full max-w-3xl space-y-6">
			<PageHeader title={t("calendarSync.title")} description={t("calendarSync.description")} />
			{!overview && !error && <Spinner size="lg" />}
			{error && <Alert tone="danger" role="alert">{error}</Alert>}
			{notice && <Alert tone="success">{notice}</Alert>}
			{overview && !overview.configured && <Alert tone="warning">{t("calendarSync.notConfigured")}</Alert>}
			{overview && (
				<>
					<Panel>
						<SectionHeading title={t("calendarSync.linked")} description={t("calendarSync.linkedDescription")} />
						<div className="mt-4 flex flex-wrap gap-2">
							<Button type="button" size="sm" disabled={!overview.configured || busy !== null} onClick={() => void connect()}>
								<ExternalLink className="h-4 w-4" />
								{busy === "connect" ? <Spinner size="sm" /> : null}
								{t("calendarSync.connect")}
							</Button>
							<Button type="button" size="sm" variant="outline" disabled={!overview.configured || busy !== null} onClick={() => void checkConnected()}>
								{busy === "check" ? <Spinner size="sm" /> : null}
								{t("calendarSync.checkConnected")}
							</Button>
						</div>
						<div className="mt-4">
							{calendars.length === 0 ? (
								<EmptyState>{t("calendarSync.none")}</EmptyState>
							) : (
								<List>
									{calendars.map((calendar) => {
										const syncing = busy === `sync-${calendar.id}`;
										return (
											<ListRow key={calendar.id} className="flex flex-wrap items-center justify-between gap-3">
												<div className="min-w-0">
													<p className="truncate text-sm font-medium text-fg">{t("calendarSync.googleLabel")}: {calendar.label || calendar.id}</p>
													<p className="text-xs text-fg-muted">
														{calendar.lastError ?? (calendar.lastSyncedAt ? t("calendarSync.lastSynced", { time: formatSyncTime(calendar.lastSyncedAt) }) : t("calendarSync.neverSynced"))}
													</p>
												</div>
												<div className="flex shrink-0 items-center gap-1">
													<Button type="button" size="sm" variant="outline" disabled={!overview.configured || busy !== null} onClick={() => void syncNow(calendar)}>
														{syncing ? <Spinner size="sm" /> : <RefreshCw className="h-4 w-4" />}
														{t("calendarSync.syncNow")}
													</Button>
													<Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => void remove(calendar)} aria-label={t("calendarSync.remove")}>
														<Trash2 className="h-4 w-4" />
													</Button>
												</div>
											</ListRow>
										);
									})}
								</List>
							)}
						</div>
					</Panel>
					<Panel>
						<div className="divide-y divide-line-subtle">
							<SettingRow label={t("calendarSync.targetLabel")} htmlFor="calendar-sync-target" description={t("calendarSync.targetDescription")}>
								<Select id="calendar-sync-target" value={targetId} disabled={calendars.length === 0 || busy !== null} onChange={(event) => void chooseTarget(event.target.value)}>
									<option value="">{t("calendarSync.targetNone")}</option>
									{calendars.map((calendar) => (
										<option key={calendar.id} value={calendar.id}>{calendar.label || calendar.id}</option>
									))}
								</Select>
							</SettingRow>
						</div>
					</Panel>
				</>
			)}
		</div>
	);
}
