-- This fork's Gatekeeper plugin (packages/plugin-app-gatekeeper) owns these tables. A core migration creates them, as
-- for the apps Mailflare ships, so that switching the plugin on only records its baseline. The last statement carries
-- over the senders the fork's earlier Gatekeeper stored on contacts.
CREATE TABLE "gatekeeper_senders" (
	"user_id" text NOT NULL,
	"email" text NOT NULL,
	"approved_at" bigint NOT NULL,
	CONSTRAINT "gatekeeper_senders_user_id_email" PRIMARY KEY("user_id", "email")
);
--> statement-breakpoint
ALTER TABLE "gatekeeper_senders" ADD CONSTRAINT "gatekeeper_senders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "gatekeeper_items" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"mailbox_id" text,
	"message_id" text NOT NULL,
	"sender_email" text NOT NULL,
	"sender" text NOT NULL,
	"subject" text NOT NULL,
	"received_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gatekeeper_items" ADD CONSTRAINT "gatekeeper_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "gatekeeper_items_user_received_idx" ON "gatekeeper_items" USING btree ("user_id","received_at");
--> statement-breakpoint
CREATE TABLE "gatekeeper_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"first_time" boolean DEFAULT true NOT NULL,
	"unapproved" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gatekeeper_settings" ADD CONSTRAINT "gatekeeper_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
INSERT INTO "gatekeeper_senders" ("user_id", "email", "approved_at")
SELECT DISTINCT "user_id", "email", 0 FROM "contacts" WHERE "approved" IS TRUE OR "priority" IS TRUE
ON CONFLICT ("user_id", "email") DO NOTHING;
