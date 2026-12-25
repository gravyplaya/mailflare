import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { conversationLabels, folders, messages } from "@/db/schema";

/**
 * Selects `columns` for every message whose conversation carries a label of its
 * own mailbox. A conversation is keyed by its thread id, or by the message id
 * when it was never threaded, so each is a branch of its own.
 *
 * The query starts from the labels and looks their messages up, so its cost
 * follows the number of labelled conversations, not the size of the mailbox.
 * CROSS JOIN keeps SQLite from reversing that order, and the thread branch is
 * covered by `messages_thread_idx`.
 */
export function labelledMessages(columns: SQL, labelFilter?: SQL, union: SQL = sql`UNION ALL`): SQL {
	const branch = (match: SQL) => sql`SELECT ${columns} FROM ${conversationLabels} CROSS JOIN ${messages} WHERE ${messages.mailboxId} = ${conversationLabels.mailboxId} AND ${match}${labelFilter ? sql` AND ${labelFilter}` : sql``}`;
	return sql`${branch(sql`${messages.threadId} = ${conversationLabels.threadKey}`)} ${union} ${branch(sql`${messages.id} = ${conversationLabels.threadKey}`)}`;
}

const conversationHasLabel = (labelFilter: SQL): SQL => inArray(messages.id, sql`(${labelledMessages(sql`${messages.id}`, labelFilter)})`);

/**
 * Matches conversations carrying `labelId`, plus legacy/imported rows that still carry `messages.folder_id`.
 * `isNotNull` keeps the predicate strictly boolean (never NULL) when `folder_id` is NULL, so negated
 * filters such as JMAP `inMailboxOtherThan` / `NOT inMailbox` still match unfiled rows.
 */
export const hasLabelId = (labelId: string) => or(
	conversationHasLabel(sql`${conversationLabels.folderId} = ${labelId}`),
	and(isNotNull(messages.folderId), eq(messages.folderId, labelId)),
)!;

/** `label:name` in search: names match without regard to case. */
export const hasLabelNamed = (name: string) => {
	const matchingFolders = sql`SELECT ${folders.id} FROM ${folders} WHERE lower(${folders.name}) = ${name.toLowerCase()}`;
	return or(
		conversationHasLabel(sql`${conversationLabels.folderId} IN (${matchingFolders})`),
		and(isNotNull(messages.folderId), inArray(messages.folderId, sql`(${matchingFolders})`)),
	)!;
};
