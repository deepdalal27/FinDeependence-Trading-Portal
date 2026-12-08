CREATE TABLE "holding_plans" (
	"symbol" text PRIMARY KEY NOT NULL,
	"stop" double precision,
	"target" double precision,
	"basis_date" date NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portfolio_trades" (
	"id" serial PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"side" text NOT NULL,
	"trade_date" date NOT NULL,
	"quantity" double precision NOT NULL,
	"price" double precision NOT NULL,
	"charges" double precision DEFAULT 0 NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watchlist_items" (
	"watchlist_id" integer NOT NULL,
	"symbol" text NOT NULL,
	"alert_above" double precision,
	"alert_below" double precision,
	"basis_date" date,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watchlist_items_watchlist_id_symbol_pk" PRIMARY KEY("watchlist_id","symbol")
);
--> statement-breakpoint
CREATE TABLE "watchlists" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "watchlist_items" ADD CONSTRAINT "watchlist_items_watchlist_id_watchlists_id_fk" FOREIGN KEY ("watchlist_id") REFERENCES "public"."watchlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portfolio_trades_symbol_idx" ON "portfolio_trades" USING btree ("symbol","trade_date");--> statement-breakpoint
CREATE INDEX "watchlist_items_symbol_idx" ON "watchlist_items" USING btree ("symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "watchlists_name_idx" ON "watchlists" USING btree ("name");--> statement-breakpoint
-- The web app's role (docs/WEB.md, "Hosting") reads every table; it may write only the user's own data. Skipped where
-- the role does not exist (tests, CI, local databases).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fd_web') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "portfolio_trades", "holding_plans", "watchlists", "watchlist_items", "user_settings" TO fd_web;
    GRANT USAGE, SELECT ON SEQUENCE "portfolio_trades_id_seq", "watchlists_id_seq" TO fd_web;
  END IF;
END $$;
