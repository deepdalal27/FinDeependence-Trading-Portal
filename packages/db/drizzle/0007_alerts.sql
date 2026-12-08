CREATE TABLE "alert_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"session" date NOT NULL,
	"kind" text NOT NULL,
	"symbol" text,
	"source" text NOT NULL,
	"severity" integer NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "alert_state" (
	"key" text PRIMARY KEY NOT NULL,
	"active" boolean NOT NULL,
	"level" double precision,
	"session" date NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "alert_events_key_idx" ON "alert_events" USING btree ("key");--> statement-breakpoint
CREATE INDEX "alert_events_session_idx" ON "alert_events" USING btree ("session");--> statement-breakpoint
-- The web app's role (docs/WEB.md, "Hosting") reads the alerts and may only mark them read. Skipped where the role
-- does not exist (tests, CI, local databases).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fd_web') THEN
    GRANT SELECT ON TABLE "alert_events", "alert_state" TO fd_web;
    GRANT UPDATE ("read_at") ON TABLE "alert_events" TO fd_web;
  END IF;
END $$;
