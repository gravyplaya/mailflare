"use client";

import { Radio, SettingRow } from "@/design-system";
import { Skeleton } from "@/components/ui/skeleton";
import { useEffect, useState } from "react";
import { authFetch } from "@/lib/auth/client";
import { useLanguage } from "@/components/language-provider";
import { Switch } from "@/components/ui/switch";

type Strictness = "relaxed" | "normal" | "strict";
type SpamSettings = { enabled?: boolean; aiEnabled?: boolean; strictness?: Strictness; error?: string };
type SpamSettingsPatch = Partial<Pick<SpamSettings, "enabled" | "aiEnabled" | "strictness">>;

const STRICTNESS_OPTIONS = [
	{ value: "relaxed", title: "settings.spam.strictness.relaxed" },
	{ value: "normal", title: "settings.spam.strictness.normal" },
	{ value: "strict", title: "settings.spam.strictness.strict" },
] as const;

export function SpamFilterSettings() {
	const { t } = useLanguage();
	const [enabled, setEnabled] = useState(true);
	const [aiEnabled, setAiEnabled] = useState(true);
	const [strictness, setStrictness] = useState<Strictness>("strict");
	const [loading, setLoading] = useState(true);
	const [loaded, setLoaded] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const apply = (data: SpamSettings) => {
		setEnabled(data.enabled !== false);
		setAiEnabled(data.aiEnabled !== false);
		setStrictness(data.strictness ?? "strict");
	};

	useEffect(() => {
		void authFetch("/api/settings/spam")
			.then(async (response) => {
				const data = await response.json() as SpamSettings;
				if (!response.ok) throw new Error(data.error ?? t("settings.spam.loadFailed"));
				apply(data);
			})
			.catch((nextError) => setError(nextError instanceof Error ? nextError.message : t("settings.spam.loadFailed")))
			.finally(() => { setLoading(false); setLoaded(true); });
		// eslint-disable-next-line react-hooks/exhaustive-deps -- reads the catalog once, like the request it guards
	}, []);

	/** Sends only what changed and shows what the server stored; `undo` puts the control back on a failure. */
	async function save(patch: SpamSettingsPatch, undo: () => void) {
		setLoading(true);
		setError(null);
		try {
			const response = await authFetch("/api/settings/spam", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(patch),
			});
			const data = await response.json() as SpamSettings;
			if (!response.ok) throw new Error(data.error ?? t("settings.spam.updateFailed"));
			apply(data);
		} catch (nextError) {
			undo();
			setError(nextError instanceof Error ? nextError.message : t("settings.spam.updateFailed"));
		} finally {
			setLoading(false);
		}
	}

	function updateEnabled(nextEnabled: boolean) {
		const previous = enabled;
		setEnabled(nextEnabled);
		return save({ enabled: nextEnabled }, () => setEnabled(previous));
	}

	function updateAiEnabled(nextAiEnabled: boolean) {
		const previous = aiEnabled;
		setAiEnabled(nextAiEnabled);
		return save({ aiEnabled: nextAiEnabled }, () => setAiEnabled(previous));
	}

	function updateStrictness(next: Strictness) {
		const previous = strictness;
		setStrictness(next);
		return save({ strictness: next }, () => setStrictness(previous));
	}

	return (
		<div>
			<SettingRow label={t("settings.spam.title")} description={t("settings.spam.description")}>
				{!loaded ? <div className="flex md:justify-end"><Skeleton className="h-6 w-11 rounded-full" /></div> : <Switch checked={enabled} disabled={loading} onCheckedChange={(value) => void updateEnabled(value)} aria-label={t("settings.spam.title")} />}
			</SettingRow>
			<SettingRow label={t("settings.spam.strictness")} description={t("settings.spam.strictnessDescription")}>
				<div role="radiogroup" aria-label={t("settings.spam.strictness")} className="space-y-2">
					{STRICTNESS_OPTIONS.map((option) => (
						<label key={option.value} className="flex cursor-pointer items-center justify-end gap-3">
							<span className="text-sm text-fg">{t(option.title)}</span>
							{!loaded ? <Skeleton className="h-4 w-4 rounded-full" /> : <Radio
								name="spam-strictness"
								checked={strictness === option.value}
								disabled={loading || !enabled}
								onChange={() => void updateStrictness(option.value)}
							/>}
						</label>
					))}
				</div>
			</SettingRow>
			<SettingRow label={t("settings.spam.aiTitle")} description={t("settings.spam.aiDescription")}>
				{!loaded ? <div className="flex md:justify-end"><Skeleton className="h-6 w-11 rounded-full" /></div> : <Switch checked={aiEnabled} disabled={loading || !enabled} onCheckedChange={(value) => void updateAiEnabled(value)} aria-label={t("settings.spam.aiTitle")} />}
			</SettingRow>
			{error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
		</div>
	);
}
