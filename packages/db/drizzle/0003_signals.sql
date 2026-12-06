CREATE TABLE "signal_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"horizon" text NOT NULL,
	"date" date NOT NULL,
	"recommendation" text NOT NULL,
	"previous" text,
	"composite" double precision,
	"previous_composite" double precision,
	"confidence" double precision,
	"reference" double precision,
	"entry_low" double precision,
	"entry_high" double precision,
	"stop" double precision,
	"target1" double precision,
	"target2" double precision,
	"change" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "signals" (
	"symbol" text NOT NULL,
	"horizon" text NOT NULL,
	"date" date NOT NULL,
	"bar_date" date,
	"recommendation" text NOT NULL,
	"composite" double precision,
	"confidence" double precision,
	"entry_type" text,
	"entry" double precision,
	"entry_low" double precision,
	"entry_high" double precision,
	"stop" double precision,
	"target1" double precision,
	"target2" double precision,
	"reward_risk1" double precision,
	"reward_risk2" double precision,
	"regime" text,
	"since" date NOT NULL,
	"detail" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid,
	CONSTRAINT "signals_symbol_horizon_pk" PRIMARY KEY("symbol","horizon")
);
--> statement-breakpoint
CREATE INDEX "signal_log_symbol_idx" ON "signal_log" USING btree ("symbol","horizon","date");--> statement-breakpoint
CREATE INDEX "signal_log_date_idx" ON "signal_log" USING btree ("date");--> statement-breakpoint
CREATE INDEX "signals_recommendation_idx" ON "signals" USING btree ("horizon","recommendation");