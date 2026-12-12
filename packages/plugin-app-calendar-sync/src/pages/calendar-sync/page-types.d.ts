export type LinkedCalendar = {
	id: string;
	label: string | null;
	lastSyncedAt: string | null;
	lastError: string | null;
};

export type CalendarSyncOverview = {
	calendars: LinkedCalendar[];
	/** False until the administrator adds a Composio API key. */
	configured: boolean;
	/** The linked calendar new Mailflare events are also added to, or null. */
	targetId: string | null;
};

export type SyncCounts = { imported: number; updated: number; removed: number };
