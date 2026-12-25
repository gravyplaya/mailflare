import { and, asc, count, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { conversationLabels, folders, jmapChanges, messages } from "@/db/schema";
import { isMissingTableError } from "@/lib/database-errors";
import { newId } from "@/lib/ids";
import { selectInBatches } from "@/lib/db-params";
import { labelledMessages } from "./conditions";
import type { NoteConversation } from "@/lib/notes/types";
import type { LabelChip } from "./types";

const chipColumns = { id: folders.id, name: folders.name, color: folders.color };

/**
 * Records an `updated` JMAP change for every message of a conversation whose labels changed so
 * JMAP states, `Email/changes` delta sync, and `jmap_query_cache` stay in sync with `conversation_labels`.
 */
async function logConversationLabelChange(db: AppDatabase, mailboxId: string, threadKeys: readonly string[]): Promise<void> {
	if (threadKeys.length === 0) return;
	const uniqueKeys = [...new Set(threadKeys)];
	try {
		const seen = new Map<string, string | null>();
		// Each key binds twice (messages.id and messages.thread_id), so 40 keys stays under D1's 100-parameter limit.
		for (let offset = 0; offset < uniqueKeys.length; offset += 40) {
			const batch = uniqueKeys.slice(offset, offset + 40);
			const affected = await db
				.select({ id: messages.id, threadId: messages.threadId })
				.from(messages)
				.where(and(eq(messages.mailboxId, mailboxId), or(inArray(messages.id, batch), inArray(messages.threadId, batch))));
			for (const row of affected) seen.set(row.id, row.threadId);
		}
		const entries = [...seen.entries()];
		// 5 bound parameters per row: 15 rows stays comfortably under D1's 100-parameter limit.
		for (let offset = 0; offset < entries.length; offset += 15) {
			const batch = entries.slice(offset, offset + 15);
			await db.insert(jmapChanges).values(batch.map(([id, threadId]) => ({
				mailboxId,
				objectType: "email" as const,
				objectId: id,
				threadId: threadId ?? id,
				change: "updated" as const,
			})));
		}
	} catch (error) {
		if (isMissingTableError(error)) return;
		throw error;
	}
}

/** The labels on one conversation, by name. */
export function listConversationLabels(db: AppDatabase, conversation: NoteConversation): Promise<LabelChip[]> {
	return db
		.selectDistinct(chipColumns)
		.from(conversationLabels)
		.innerJoin(folders, eq(folders.id, conversationLabels.folderId))
		.where(and(eq(conversationLabels.mailboxId, conversation.mailboxId), inArray(conversationLabels.threadKey, conversation.threadKeys)))
		.orderBy(asc(folders.name));
}

/**
 * Puts a label of the conversation's mailbox on it, or takes it off. False when
 * the label belongs to another mailbox. Applying twice is a no-op, and the mail
 * stays where it is.
 */
export async function setConversationLabel(db: AppDatabase, conversation: NoteConversation, labelId: string, applied: boolean): Promise<boolean> {
	const [label] = await db
		.select({ id: folders.id, mailboxId: folders.mailboxId })
		.from(folders)
		.where(eq(folders.id, labelId))
		.limit(1);
	if (!label || label.mailboxId !== conversation.mailboxId) return false;
	const onConversation = and(eq(conversationLabels.folderId, labelId), inArray(conversationLabels.threadKey, conversation.threadKeys));
	const [existing] = await db.select({ id: conversationLabels.id }).from(conversationLabels).where(onConversation).limit(1);
	if (!applied) {
		if (existing) {
			await db.delete(conversationLabels).where(onConversation);
			await logConversationLabelChange(db, conversation.mailboxId, conversation.threadKeys);
		}
		return true;
	}
	if (!existing) {
		await db
			.insert(conversationLabels)
			.values({ id: newId("clbl"), folderId: labelId, mailboxId: conversation.mailboxId, threadKey: conversation.threadKey, createdAt: new Date() })
			.onConflictDoNothing();
		await logConversationLabelChange(db, conversation.mailboxId, conversation.threadKeys);
	}
	return true;
}

/**
 * Records a label chosen by a routing rule. The message itself keeps a null
 * folder id, so it stays in the inbox.
 */
export async function applyFolderLabel(db: AppDatabase, mailboxId: string, threadKey: string, folderId: string): Promise<void> {
	try {
		const [existing] = await db
			.select({ id: conversationLabels.id })
			.from(conversationLabels)
			.where(and(eq(conversationLabels.folderId, folderId), eq(conversationLabels.mailboxId, mailboxId), eq(conversationLabels.threadKey, threadKey)))
			.limit(1);
		if (existing) return;
		await db
			.insert(conversationLabels)
			.values({ id: newId("clbl"), folderId, mailboxId, threadKey, createdAt: new Date() })
			.onConflictDoNothing();
		await logConversationLabelChange(db, mailboxId, [threadKey]);
	} catch (error) {
		if (isMissingTableError(error)) return;
		throw error;
	}
}

/**
 * The labels of each list row's conversation, by message id. An install that
 * has not applied the migration yet has none.
 */
export async function labelsForRows(
	db: AppDatabase,
	rows: Array<{ id: string; mailboxId: string | null; threadId: string | null }>,
): Promise<Map<string, LabelChip[]>> {
	const result = new Map<string, LabelChip[]>();
	const scoped = rows.filter((row): row is { id: string; mailboxId: string; threadId: string | null } => !!row.mailboxId);
	if (scoped.length === 0) return result;
	const keys = scoped.flatMap((row) => [row.id, ...(row.threadId ? [row.threadId] : [])]);
	const mailboxIds = [...new Set(scoped.map((row) => row.mailboxId))];
	let found: Array<{ mailboxId: string; threadKey: string; id: string; name: string; color: string }>;
	try {
		found = await selectInBatches(keys, (batch) => db
			.select({ mailboxId: conversationLabels.mailboxId, threadKey: conversationLabels.threadKey, id: folders.id, name: folders.name, color: folders.color })
			.from(conversationLabels)
			.innerJoin(folders, eq(folders.id, conversationLabels.folderId))
			.where(and(inArray(conversationLabels.mailboxId, mailboxIds), inArray(conversationLabels.threadKey, batch))));
	} catch (error) {
		if (isMissingTableError(error)) return result;
		throw error;
	}
	if (found.length === 0) return result;
	found.sort((a, b) => a.name.localeCompare(b.name));
	for (const row of scoped) {
		const chips = new Map<string, LabelChip>();
		for (const label of found) {
			if (label.mailboxId === row.mailboxId && (label.threadKey === row.id || label.threadKey === row.threadId)) {
				chips.set(label.id, { id: label.id, name: label.name, color: label.color });
			}
		}
		if (chips.size > 0) result.set(row.id, [...chips.values()]);
	}
	return result;
}

/** Unread and total messages carrying each label across folders (excluding trash, spam and drafts), for the sidebar badges. */
export async function countInboxLabels(db: AppDatabase, scope: SQL): Promise<Record<string, { total: number; unread: number }>> {
	const counts: Record<string, { total: number; unread: number }> = {};
	try {
		// UNION drops a message matched both by its thread id and by its own id.
		const pairs = labelledMessages(sql`${conversationLabels.folderId} AS label_id, ${messages.id} AS message_id`, undefined, sql`UNION`);
		const rows = await db
			.select({ folderId: sql<string>`labelled.label_id`, direction: messages.direction, read: messages.read, total: count() })
			.from(sql`(${pairs}) AS labelled`)
			.crossJoin(messages)
			.where(and(
				eq(messages.id, sql`labelled.message_id`),
				scope,
				notInArray(messages.status, ["trash", "spam", "draft", "template"]),
				// Rows whose legacy folder_id already matches this label are counted in buildMessageCounts.
				or(isNull(messages.folderId), ne(messages.folderId, sql`labelled.label_id`)),
			))
			.groupBy(sql`labelled.label_id`, messages.direction, messages.read);
		for (const row of rows) {
			const entry = counts[row.folderId] ?? { total: 0, unread: 0 };
			const weight = Number(row.total) || 0;
			entry.total += weight;
			if (row.direction === "inbound" && !row.read) entry.unread += weight;
			counts[row.folderId] = entry;
		}
	} catch (error) {
		if (isMissingTableError(error)) return counts;
		throw error;
	}
	return counts;
}
