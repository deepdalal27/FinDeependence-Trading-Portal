CREATE TABLE "signal_outcomes" (
	"signal_log_id" integer PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"horizon" text NOT NULL,
	"signal_date" date NOT NULL,
	"recommendation" text NOT NULL,
	"confidence" double precision,
	"entry_type" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"final" boolean NOT NULL,
	"entry_date" date,
	"entry_price" double precision,
	"exit_date" date,
	"exit_reason" text,
	"sessions" integer,
	"gross_return_pct" double precision,
	"net_return_pct" double precision,
	"r_multiple" double precision,
	"target1_before_stop" boolean,
	"mfe_pct" double precision,
	"mae_pct" double precision,
	"benchmark_return_pct" double precision,
	"live_until" date,
	"as_of" date,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid
);
--> statement-breakpoint
ALTER TABLE "signal_log" ADD COLUMN "entry_type" text;--> statement-breakpoint
CREATE INDEX "signal_outcomes_horizon_idx" ON "signal_outcomes" USING btree ("horizon","status");--> statement-breakpoint
CREATE INDEX "signal_outcomes_symbol_idx" ON "signal_outcomes" USING btree ("symbol","horizon","signal_date");