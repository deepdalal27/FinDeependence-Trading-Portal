CREATE TABLE "fundamental_reads" (
	"source" text NOT NULL,
	"symbol" text NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"reader_version" integer NOT NULL,
	"run_id" uuid,
	CONSTRAINT "fundamental_reads_source_symbol_pk" PRIMARY KEY("source","symbol")
);
--> statement-breakpoint
ALTER TABLE "fundamental_bundles" ADD COLUMN "source" text DEFAULT 'NSE_FILINGS' NOT NULL;