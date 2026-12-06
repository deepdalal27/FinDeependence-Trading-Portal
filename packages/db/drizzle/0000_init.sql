CREATE TABLE "corporate_actions" (
	"symbol" text NOT NULL,
	"ex_date" date NOT NULL,
	"action_type" text NOT NULL,
	"purpose" text NOT NULL,
	"adjustment_factor" double precision NOT NULL,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid,
	CONSTRAINT "corporate_actions_symbol_ex_date_purpose_pk" PRIMARY KEY("symbol","ex_date","purpose")
);
--> statement-breakpoint
CREATE TABLE "daily_bars" (
	"symbol" text NOT NULL,
	"series" text NOT NULL,
	"date" date NOT NULL,
	"open" double precision NOT NULL,
	"high" double precision NOT NULL,
	"low" double precision NOT NULL,
	"close" double precision NOT NULL,
	"prev_close" double precision,
	"last" double precision,
	"volume" bigint NOT NULL,
	"traded_value" double precision,
	"vwap" double precision,
	"delivery_qty" bigint,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid,
	CONSTRAINT "daily_bars_symbol_series_date_pk" PRIMARY KEY("symbol","series","date")
);
--> statement-breakpoint
CREATE TABLE "data_quality_issues" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" uuid,
	"entity" text NOT NULL,
	"key" text NOT NULL,
	"date" date,
	"code" text NOT NULL,
	"severity" text NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fundamental_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"kind" text NOT NULL,
	"basis" text NOT NULL,
	"payload" jsonb NOT NULL,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "index_bars" (
	"index_name" text NOT NULL,
	"date" date NOT NULL,
	"open" double precision,
	"high" double precision,
	"low" double precision,
	"close" double precision NOT NULL,
	"volume" double precision,
	"turnover_cr" double precision,
	"pe" double precision,
	"pb" double precision,
	"div_yield" double precision,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid,
	CONSTRAINT "index_bars_index_name_date_pk" PRIMARY KEY("index_name","date")
);
--> statement-breakpoint
CREATE TABLE "ingestion_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ingestion_watermarks" (
	"dataset" text NOT NULL,
	"key" text NOT NULL,
	"earliest_date" date,
	"latest_date" date,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingestion_watermarks_dataset_key_pk" PRIMARY KEY("dataset","key")
);
--> statement-breakpoint
CREATE TABLE "instruments" (
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"series" text,
	"name" text,
	"isin" text,
	"sector" text,
	"industry" text,
	"market_cap_cr" double precision,
	"market_cap_category" text DEFAULT 'UNKNOWN' NOT NULL,
	"stockscans_key" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid,
	CONSTRAINT "instruments_exchange_symbol_pk" PRIMARY KEY("exchange","symbol")
);
--> statement-breakpoint
CREATE TABLE "live_index_values" (
	"index_name" text PRIMARY KEY NOT NULL,
	"group_name" text,
	"last" double precision NOT NULL,
	"previous_close" double precision,
	"change" double precision,
	"pct_change" double precision,
	"open" double precision,
	"high" double precision,
	"low" double precision,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "live_quotes" (
	"symbol" text PRIMARY KEY NOT NULL,
	"series" text,
	"last" double precision NOT NULL,
	"open" double precision,
	"high" double precision,
	"low" double precision,
	"prev_close" double precision,
	"change" double precision,
	"pct_change" double precision,
	"volume" double precision,
	"value_cr" double precision,
	"high_52w" double precision,
	"low_52w" double precision,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "market_breadth" (
	"date" date PRIMARY KEY NOT NULL,
	"total_stocks" bigint NOT NULL,
	"advances" bigint NOT NULL,
	"declines" bigint NOT NULL,
	"unchanged" bigint NOT NULL,
	"ad_ratio" double precision,
	"total_volume" double precision,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid
);
--> statement-breakpoint
CREATE INDEX "daily_bars_date_idx" ON "daily_bars" USING btree ("date");--> statement-breakpoint
CREATE UNIQUE INDEX "dq_issue_uniq" ON "data_quality_issues" USING btree ("entity","key","code",coalesce("date", '1900-01-01'));--> statement-breakpoint
CREATE INDEX "fund_snap_symbol_kind_idx" ON "fundamental_snapshots" USING btree ("symbol","kind","retrieved_at");