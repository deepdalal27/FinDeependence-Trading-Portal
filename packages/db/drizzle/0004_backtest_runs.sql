CREATE TABLE "backtest_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"horizon" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"code" text,
	"params" jsonb NOT NULL,
	"summary" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid
);
