CREATE TABLE "filing_backfill" (
	"symbol" text PRIMARY KEY NOT NULL,
	"listed_at" timestamp with time zone,
	"filings" integer,
	"done_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "filings" (
	"id" serial PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"format" text NOT NULL,
	"basis" text NOT NULL,
	"period_start" date,
	"period_end" date NOT NULL,
	"audited" boolean,
	"revision" boolean DEFAULT false NOT NULL,
	"filed_at" timestamp with time zone,
	"xbrl_url" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"layout" text,
	"fetched_at" timestamp with time zone,
	"run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "financial_periods" (
	"symbol" text NOT NULL,
	"basis" text NOT NULL,
	"kind" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"layout" text NOT NULL,
	"fiscal_year_end" date,
	"filed_at" timestamp with time zone,
	"xbrl_url" text NOT NULL,
	"values" jsonb NOT NULL,
	"extra" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid,
	CONSTRAINT "financial_periods_symbol_basis_kind_period_end_pk" PRIMARY KEY("symbol","basis","kind","period_end")
);
--> statement-breakpoint
CREATE TABLE "fundamental_bundles" (
	"symbol" text PRIMARY KEY NOT NULL,
	"assembled_at" timestamp with time zone NOT NULL,
	"fingerprint" text NOT NULL,
	"basis" text,
	"layout" text,
	"latest_period" date,
	"payload" text NOT NULL,
	"bytes" integer NOT NULL,
	"run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "pledge_snapshots" (
	"symbol" text NOT NULL,
	"as_of" date NOT NULL,
	"promoter_pledged_pct" double precision,
	"promoter_pct" double precision,
	"all_pledged_pct" double precision,
	"total_shares" double precision,
	"filed_at" timestamp with time zone,
	"retrieved_at" timestamp with time zone NOT NULL,
	"run_id" uuid,
	CONSTRAINT "pledge_snapshots_symbol_as_of_pk" PRIMARY KEY("symbol","as_of")
);
--> statement-breakpoint
CREATE TABLE "shareholding_quarters" (
	"symbol" text NOT NULL,
	"period_end" date NOT NULL,
	"filed_at" timestamp with time zone,
	"promoter_pct" double precision,
	"public_pct" double precision,
	"fii_pct" double precision,
	"dii_pct" double precision,
	"government_pct" double precision,
	"shareholders" double precision,
	"total_shares" double precision,
	"xbrl_url" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid,
	CONSTRAINT "shareholding_quarters_symbol_period_end_pk" PRIMARY KEY("symbol","period_end")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "filings_url_idx" ON "filings" USING btree ("xbrl_url");--> statement-breakpoint
CREATE INDEX "filings_symbol_idx" ON "filings" USING btree ("symbol","period_end");--> statement-breakpoint
CREATE INDEX "filings_status_idx" ON "filings" USING btree ("status");