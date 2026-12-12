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

import { previewStoredBackup } from "@/lib/backups/restore-service";

/** The dry run for a backup the installation keeps in storage. It is read there as a stream, so its size does not matter. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const access = await authorize(request, false);
	if (access.error || !access.user) return access.error;
	try {
		const preview = await previewStoredBackup(access.env, (await params).id);
		if (!preview) return NextResponse.json({ error: "Backup not found" }, { status: 404 });
		return NextResponse.json({ preview });
	} catch (error) {
		return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to read the backup" }, { status: 400 });
	}
}
