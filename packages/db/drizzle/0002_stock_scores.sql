CREATE TABLE "stock_scores" (
	"symbol" text PRIMARY KEY NOT NULL,
	"date" date NOT NULL,
	"bar_date" date,
	"close" double precision,
	"sector" text,
	"market_cap_category" text,
	"swing" double precision,
	"swing_status" text NOT NULL,
	"positional" double precision,
	"positional_status" text NOT NULL,
	"investment" double precision,
	"investment_status" text NOT NULL,
	"technical" double precision,
	"momentum" double precision,
	"fundamental" double precision,
	"risk" double precision,
	"risk_level" text,
	"failed_filters" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"detail" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid
);
--> statement-breakpoint
CREATE INDEX "stock_scores_date_idx" ON "stock_scores" USING btree ("date");