import { NextResponse } from "next/server";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";

/** Primary-admin gate for restoring a stored backup; a change must also come from this site. */
async function authorize(request: Request, change: boolean) {
	const env = getEnv();
	try {
		const user = await requireUser(env, request);
		assertPrimaryAdmin(user);
		if (change && !hasValidSessionMutationOrigin(request)) return { env, error: NextResponse.json({ error: "Invalid origin" }, { status: 403 }) };
		return { env, user, error: null };
	} catch {
		return { env, user: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

import { restoreRefusal, restoreStoredWithChoices } from "@/lib/backups/restore-service";
import type { RestoreChoices } from "@/lib/backups/preview";
import { createAuditLog } from "@/lib/mailboxes/audit";

/** Restores a backup the installation keeps in storage, after its preview; the backup is read there as a stream. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const access = await authorize(request, true);
	if (access.error || !access.user) return access.error;
	try {
		const body = (await request.json().catch(() => ({}))) as { choices?: RestoreChoices };
		const { safetyBackupKey, migrations, missingFiles } = await restoreStoredWithChoices(access.env, (await params).id, body.choices ?? {});
		console.info("Backup restored from storage", { safetyBackupKey, actor: access.user.id });
		await createAuditLog(access.env, { action: "backup.restored", metadata: { safetyBackupKey, actorUserId: access.user.id } }).catch((error) => console.error("Restore audit entry failed", error));
		return NextResponse.json({ ok: true, safetyBackupKey, migrations, missingFiles });
	} catch (error) {
		if (error instanceof Error && error.message === "Backup not found") return NextResponse.json({ error: "Backup not found" }, { status: 404 });
		const refusal = restoreRefusal(error);
		if (refusal) return NextResponse.json(refusal.body, { status: refusal.status });
		return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to restore backup" }, { status: 400 });
	}
}
