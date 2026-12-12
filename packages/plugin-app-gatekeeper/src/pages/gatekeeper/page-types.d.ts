export type GatekeeperItem = {
	id: string;
	messageId: string;
	/** The sender as written in the message. */
	sender: string;
	senderEmail: string;
	subject: string;
	receivedAt: string;
};

export type GatekeeperRules = { firstTime: boolean; unapproved: boolean };

export type GatekeeperOverview = { items: GatekeeperItem[]; rules: GatekeeperRules };
