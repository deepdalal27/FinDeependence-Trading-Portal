CREATE TABLE "oauth_connections" (
	"provider" text PRIMARY KEY NOT NULL,
	"redirect_uri" text NOT NULL,
	"client" text NOT NULL,
	"tokens" text,
	"scope" text,
	"expires_at" timestamp with time zone,
	"connected_at" timestamp with time zone,
	"refreshed_at" timestamp with time zone,
	"problem" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- The web app's role (docs/WEB.md, "Hosting") keeps the user's StockScans sign-in here: it reads and writes this table
-- (SELECT ... FOR UPDATE serialises token refreshes). Skipped where the role does not exist (tests, CI, local databases).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fd_web') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "oauth_connections" TO fd_web;
  END IF;
END $$;
