import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { getEnv } from "@mailflare/plugin-sdk/host/lib/cloudflare";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { agentDraftMetadata, messages } from "@mailflare/plugin-sdk/host/db/schema";
import { requireUser } from "@mailflare/plugin-sdk/host/lib/auth/cookies";
import { deleteMessageAttachment, getAttachmentForUser } from "@mailflare/plugin-sdk/host/lib/email/attachments";
import { userOwnsDraft } from "../../../utils";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

type DraftAttachmentRouteParams = {
	params: Promise<{ id: string; attachmentId: string }>;
};

/** Drop one file from a draft, e.g. an attachment carried over by Forward the user does not want to send. */
async function deleteHandler(request: Request, { params }: DraftAttachmentRouteParams) {
	const { id, attachmentId } = await params;
	const env = getEnv();
	const user = await requireUser(env, request);
	const db = getDb(env);
	const [draft] = await db.select().from(messages).where(eq(messages.id, id)).limit(1);

	if (!userOwnsDraft(draft, user.id)) {
		return NextResponse.json({ error: "Draft not found" }, { status: 404 });
	}

	const removed = await deleteMessageAttachment(env, id, attachmentId);
	if (!removed) {
		return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
	}
	await db.update(agentDraftMetadata).set({ revision: sql`${agentDraftMetadata.revision} + 1`, humanEditedAt: new Date() }).where(eq(agentDraftMetadata.draftId, id));
	return NextResponse.json({ ok: true });
}

/** Serves one draft attachment, such as an image the body embeds. */
async function getHandler(request: Request, { params }: DraftAttachmentRouteParams) {
	const { id, attachmentId } = await params;
	const env = getEnv();
	const user = await requireUser(env, request);
	const result = await getAttachmentForUser(env, user, id, attachmentId);
	if (!result) return new Response("Not found", { status: 404 });

	const { attachment, object } = result;
	const headers = new Headers();
	object.writeHttpMetadata(headers);
	headers.set("Content-Type", attachment.contentType);
	headers.set("Content-Length", String(attachment.size));
	headers.set("Content-Disposition", 'inline; filename="' + attachment.filename.replace(/["\\\r\n]/g, "_") + '"');
	headers.set("X-Content-Type-Options", "nosniff");
	headers.set("Cache-Control", "private, max-age=3600");
	return new Response(object.body, { headers });
}

export const GET = appGate("app-email", getHandler);
export const DELETE = appGate("app-email", deleteHandler);
