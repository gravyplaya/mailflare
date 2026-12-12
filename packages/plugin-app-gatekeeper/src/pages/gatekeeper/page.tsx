"use client";

import { useEffect, useState } from "react";
import { Check } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { Alert, Button, EmptyState, List, ListRow, PageHeader, Panel, SettingRow, Spinner, Switch } from "@mailflare/plugin-sdk/host/design-system";
import type { GatekeeperItem, GatekeeperOverview, GatekeeperRules } from "./page-types";
import { API, formatReceived, readAnswer, senderName } from "./page-utils";

/** The account's Gatekeeper list: mail waiting for a decision about its sender, and the rules that put it there. */
export default function GatekeeperPage() {
	const { t } = useLanguage();
	const [overview, setOverview] = useState<GatekeeperOverview | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const send = (method: "POST" | "PUT", path: string, body: unknown) =>
		authFetch(path ? `${API}/${path}` : API, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

	/** Sends a change and shows the list the server stored afterwards, or why it failed. */
	async function run(key: string, action: () => Promise<GatekeeperOverview>) {
		setBusy(key);
		setError(null);
		try {
			setOverview(await action());
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : t("gatekeeper.actionFailed"));
		} finally {
			setBusy(null);
		}
	}

	const approve = (item: GatekeeperItem) => run(`approve-${item.id}`, async () => {
		const answer = await readAnswer<{ items: GatekeeperItem[] }>(await send("POST", "approve", { email: item.senderEmail }), t("gatekeeper.actionFailed"));
		return { items: answer.items, rules: overview?.rules ?? { firstTime: true, unapproved: true } };
	});

	const saveRules = (rules: Partial<GatekeeperRules>) => run("rules", async () => readAnswer<GatekeeperOverview>(await send("PUT", "", rules), t("gatekeeper.actionFailed")));

	useEffect(() => {
		let active = true;
		void authFetch(API)
			.then((response) => readAnswer<GatekeeperOverview>(response, t("gatekeeper.loadFailed")))
			.then((next) => {
				if (active) setOverview(next);
			})
			.catch((cause: unknown) => {
				if (active) setError(cause instanceof Error ? cause.message : t("gatekeeper.loadFailed"));
			});
		return () => {
			active = false;
		};
	}, [t]);

	const rules = overview?.rules;

	return (
		<div className="mx-auto w-full max-w-3xl space-y-6">
			<PageHeader title={t("gatekeeper.title")} description={t("gatekeeper.description")} />
			{error && <Alert tone="danger" role="alert">{error}</Alert>}
			{!overview && !error && <Spinner size="lg" />}
			{overview && (
				<>
					<Panel>
						{overview.items.length === 0 ? (
							<EmptyState>{t("gatekeeper.empty")}</EmptyState>
						) : (
							<List>
								{overview.items.map((item) => (
									<ListRow key={item.id} className="flex flex-wrap items-center justify-between gap-3">
										<div className="min-w-0">
											<p className="truncate text-sm font-medium text-fg">{senderName(item.sender)} <span className="font-normal text-fg-muted">&lt;{item.senderEmail}&gt;</span></p>
											<p className="truncate text-sm text-fg-body">{item.subject || t("gatekeeper.noSubject")}</p>
											<p className="text-xs text-fg-muted">{formatReceived(item.receivedAt)}</p>
										</div>
										<Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void approve(item)}>
											{busy === `approve-${item.id}` ? <Spinner size="sm" /> : <Check className="h-4 w-4" />}
											{t("gatekeeper.approve")}
										</Button>
									</ListRow>
								))}
							</List>
						)}
					</Panel>
					{rules && (
						<Panel>
							<div className="divide-y divide-line-subtle">
								<SettingRow label={t("gatekeeper.settings.firstTime")} description={t("gatekeeper.settings.firstTimeDescription")} htmlFor="gatekeeper-first-time">
									<Switch id="gatekeeper-first-time" checked={rules.firstTime} disabled={busy !== null || !rules.unapproved} onCheckedChange={(firstTime) => void saveRules({ firstTime })} />
								</SettingRow>
								<SettingRow label={t("gatekeeper.settings.unapproved")} description={t("gatekeeper.settings.unapprovedDescription")} htmlFor="gatekeeper-unapproved">
									<Switch id="gatekeeper-unapproved" checked={rules.unapproved} disabled={busy !== null || !rules.firstTime} onCheckedChange={(unapproved) => void saveRules({ unapproved })} />
								</SettingRow>
							</div>
						</Panel>
					)}
				</>
			)}
		</div>
	);
}
