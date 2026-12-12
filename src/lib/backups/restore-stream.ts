import type { DatabaseBackupDocument, DatabaseBackupTable, DatabaseRecord } from "./types";

/** Everything before the tables: what made the backup, which tables it holds, and, for one app's download, which app. */
export type BackupStreamHeader = Omit<DatabaseBackupDocument, "format" | "version" | "tables"> & {
	format: string;
	version: 1 | 2;
};

export interface BackupStreamHandlers {
	onHeader(header: BackupStreamHeader): Promise<void> | void;
	onTable(table: DatabaseBackupTable): Promise<void> | void;
	onRow(table: DatabaseBackupTable, row: DatabaseRecord): Promise<void> | void;
	/**
	 * The members that follow the tables, such as `files`, once the whole document was read. There are none in the
	 * older layout, where the tables come last.
	 */
	onEnd?(trailer: Record<string, unknown>): Promise<void> | void;
}

/** The header ends with this key; everything before it is a self-contained object minus its closing brace. */
const TABLES_MARKER = '"tables":';
/** The members after the tables describe stored files; a document with more than this has something else wrong. */
const MAX_TRAILER_BYTES = 8 * 1024 * 1024;

const isSpace = (ch: string) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
const describe = (ch: string | undefined) => (ch === undefined ? "the end of the file" : JSON.stringify(ch));

/**
 * Reads a backup document incrementally and hands its pieces to `handlers`:
 * the header object once, then each table and each of its records as they
 * complete, and last the members after the tables. The scanner is
 * string-aware, so braces and quotes inside record values never confuse it,
 * and it holds no more than the current record (plus the small trailer) — a
 * backup far larger than memory restores the same as a small one.
 *
 * The document must be whole: a stream that ends before the final brace is an
 * error, not a partial restore.
 */
export async function scanBackupStream(stream: ReadableStream<Uint8Array>, handlers: BackupStreamHandlers): Promise<void> {
	const decoder = new TextDecoder();
	let pending = "";
	let pos = 0;
	let done = false;
	let state: "header" | "tables-open" | "tables" | "rows" | "between" | "trailer" | "member-name" | "member" = "header";
	let table: DatabaseBackupTable | null = null;
	// Scanner state for record bodies, carried across chunk boundaries.
	let depth = 0;
	let inString = false;
	let escaped = false;
	let rowStart = -1;
	// The member after the tables being read, kept whole until its value ends.
	let memberStart = -1;
	let memberKey = "";
	let memberKind: "nested" | "string" | "scalar" | null = null;
	const trailer: Record<string, unknown> = {};
	let trailerBytes = 0;

	const fail = (why: string): never => {
		throw new Error(`The backup file is not a valid Mailflare backup (${why})`);
	};

	/** Parses JSON or fails with the scanner's error; lets callers assign directly. */
	const parseJsonOr = <T>(text: string, why: string): T => {
		try {
			return JSON.parse(text) as T;
		} catch {
			return fail(why);
		}
	};

	const skipSpace = () => {
		while (pos < pending.length && isSpace(pending[pos])) pos++;
	};

	/** Completes the next structural unit; false means the stream must supply more. */
	async function step(): Promise<boolean> {
		switch (state) {
			case "header": {
				const marker = pending.indexOf(TABLES_MARKER, pos);
				if (marker === -1) {
					if (pending.length > 1024 * 1024) fail("the document never reaches its tables");
					return false;
				}
				const header = parseJsonOr<BackupStreamHeader>(`${pending.slice(0, marker).replace(/,$/, "")}}`, "the document header is malformed");
				if (header.format !== "mailflare-database-backup" || (header.version !== 1 && header.version !== 2) || typeof header.createdAt !== "string") {
					fail("unknown format");
				}
				pos = marker + TABLES_MARKER.length;
				await handlers.onHeader(header);
				state = "tables-open";
				return true;
			}
			case "tables-open": {
				skipSpace();
				if (pos >= pending.length) return false;
				if (pending[pos] !== "{") fail(`${describe(pending[pos])} where the tables should open`);
				pos++;
				state = "tables";
				return true;
			}
			case "tables": {
				skipSpace();
				if (pos >= pending.length) return false;
				if (pending[pos] === "}") {
					pos++;
					state = "trailer";
					return true;
				}
				if (pending[pos] !== '"') fail(`${describe(pending[pos])} where a table name was expected`);
				const closeQuote = pending.indexOf('"', pos + 1);
				if (closeQuote === -1) return false;
				const name = pending.slice(pos + 1, closeQuote);
				if (pending.startsWith(":[", closeQuote + 1)) {
					table = name as DatabaseBackupTable;
					pos = closeQuote + 3;
					await handlers.onTable(table);
					state = "rows";
					return true;
				}
				if (pending.length < closeQuote + 3) return false;
				fail(`the ${name} table entry is malformed`);
			}
			case "rows": {
				for (; pos < pending.length; pos++) {
					const ch = pending[pos];
					if (inString) {
						if (escaped) escaped = false;
						else if (ch === "\\") escaped = true;
						else if (ch === '"') inString = false;
						continue;
					}
					if (ch === '"') {
						inString = true;
						continue;
					}
					if (ch === "{") {
						depth++;
						if (depth === 1) rowStart = pos;
						continue;
					}
					if (ch === "}") {
						depth--;
						if (depth === 0) {
							const row = parseJsonOr<DatabaseRecord>(pending.slice(rowStart, pos + 1), "a record is not valid JSON");
							await handlers.onRow(table as DatabaseBackupTable, row);
							rowStart = -1;
							continue;
						}
						if (depth < 0) fail("unbalanced records");
						continue;
					}
					if (depth === 0) {
						if (ch === "]") {
							pos++;
							state = "between";
							return true;
						}
						if (ch === "," || isSpace(ch)) continue;
						fail(`${describe(ch)} inside a table`);
					}
				}
				return false;
			}
			case "between": {
				skipSpace();
				if (pos >= pending.length) return false;
				if (pending[pos] === ",") {
					pos++;
					state = "tables";
					return true;
				}
				if (pending[pos] === "}") {
					pos++;
					state = "trailer";
					return true;
				}
				fail(`${describe(pending[pos])} after a table`);
			}
			case "trailer": {
				skipSpace();
				if (pos >= pending.length) return false;
				if (pending[pos] === "}") {
					// The older layout ends right after the tables.
					pos++;
					done = true;
					return true;
				}
				if (pending[pos] !== ",") fail(`${describe(pending[pos])} after the tables`);
				pos++;
				state = "member-name";
				return true;
			}
			case "member-name": {
				skipSpace();
				if (pos >= pending.length) return false;
				// A member is `"name":value`; its value is read whole, whatever it holds.
				memberStart = pos;
				if (pending[pos] !== "\"") fail(`${describe(pending[pos])} where a member name was expected after the tables`);
				const closeQuote = pending.indexOf("\"", pos + 1);
				if (closeQuote === -1) return false;
				memberKey = pending.slice(pos + 1, closeQuote);
				if (!pending.startsWith(":", closeQuote + 1)) {
					if (pending.length < closeQuote + 2) return false;
					fail(`the ${memberKey} member is malformed`);
				}
				pos = closeQuote + 2;
				memberKind = null;
				inString = false;
				escaped = false;
				depth = 0;
				state = "member";
				return true;
			}
			case "member": {
				if (memberKind === null) {
					skipSpace();
					if (pos >= pending.length) return false;
					memberKind = pending[pos] === "{" || pending[pos] === "[" ? "nested" : pending[pos] === "\"" ? "string" : "scalar";
				}
				for (; pos < pending.length; pos++) {
					const ch = pending[pos];
					if (memberKind !== "scalar") {
						if (inString) {
							if (escaped) escaped = false;
							else if (ch === "\\") escaped = true;
							else if (ch === "\"") inString = false;
							continue;
						}
						if (ch === "\"") {
							if (memberKind === "string") {
								pos++;
								break;
							}
							inString = true;
							continue;
						}
						if (ch === "{" || ch === "[") depth++;
						else if (ch === "}" || ch === "]") {
							depth--;
							if (depth === 0) {
								pos++;
								break;
							}
							if (depth < 0) fail("unbalanced content after the tables");
						}
						continue;
					}
						// A number, true, false or null ends at the separator or the final brace that follows it.
						if (ch === "," || ch === "}" || isSpace(ch)) break;
						if (ch === "{" || ch === "[" || ch === "\"") fail(`the ${memberKey} member is malformed`);
					}
				// A nested value or a string that is not closed yet needs the rest of the stream.
				if (pos >= pending.length && memberKind !== "scalar") return false;
				const text = pending.slice(memberStart, pos);
				trailerBytes += text.length;
				if (trailerBytes > MAX_TRAILER_BYTES) fail("the members after the tables are too large");
				trailer[memberKey] = parseJsonOr<Record<string, unknown>>(`{${text}}`, `the ${memberKey} member is malformed`)[memberKey];
				memberStart = -1;
				state = "trailer";
				return true;
			}
		}
	}

	async function drain(final: boolean): Promise<void> {
		while (!done && (await step()));
		// Drop everything consumed, keeping what is under construction (a record, or a member after the tables);
		// its start index is rebased onto the shortened buffer.
		const hold = Math.min(...[rowStart, memberStart].filter((index) => index >= 0), pos);
		if (hold > 0) {
			if (rowStart >= 0) rowStart -= hold;
			if (memberStart >= 0) memberStart -= hold;
			pos -= hold;
			pending = pending.slice(hold);
		}
		if (!final) return;
		if (!done) fail("the document ends unexpectedly");
		await handlers.onEnd?.(trailer);
		skipSpace();
		if (pos < pending.length) fail("unexpected content after the document");
	}

	const reader = stream.getReader();
	try {
		for (;;) {
			const { done: streamDone, value } = await reader.read();
			if (streamDone) break;
			pending += decoder.decode(value, { stream: true });
			await drain(false);
		}
		pending += decoder.decode();
		await drain(true);
	} finally {
		reader.releaseLock();
	}
}
