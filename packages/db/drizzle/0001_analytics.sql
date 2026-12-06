CREATE TABLE "instrument_classifications" (
	"symbol" text NOT NULL,
	"valid_from" date NOT NULL,
	"listed" boolean NOT NULL,
	"name" text,
	"isin" text,
	"series" text,
	"listing_date" date,
	"face_value" double precision,
	"sector" text,
	"market_cap_category" text NOT NULL,
	"indices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid,
	CONSTRAINT "instrument_classifications_symbol_valid_from_pk" PRIMARY KEY("symbol","valid_from")
);
--> statement-breakpoint
CREATE TABLE "market_regime" (
	"date" date PRIMARY KEY NOT NULL,
	"benchmark" text NOT NULL,
	"label" text NOT NULL,
	"score" double precision,
	"trend_score" double precision,
	"breadth_score" double precision,
	"volatility_state" text,
	"leadership" text,
	"sessions_in_regime" integer NOT NULL,
	"since" date,
	"report" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "sector_strength" (
	"date" date NOT NULL,
	"scheme" text NOT NULL,
	"name" text NOT NULL,
	"rank" integer,
	"score" double precision,
	"quadrant" text,
	"rs_trend" double precision,
	"rs_momentum" double precision,
	"relative_3m" double precision,
	"members" integer,
	"above50_pct" double precision,
	"above200_pct" double precision,
	"detail" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid,
	CONSTRAINT "sector_strength_date_scheme_name_pk" PRIMARY KEY("date","scheme","name")
);
--> statement-breakpoint
CREATE TABLE "universe_breadth" (
	"date" date PRIMARY KEY NOT NULL,
	"traded" integer NOT NULL,
	"advances" integer NOT NULL,
	"declines" integer NOT NULL,
	"unchanged" integer NOT NULL,
	"with50" integer NOT NULL,
	"above50" integer NOT NULL,
	"with200" integer NOT NULL,
	"above200" integer NOT NULL,
	"with252" integer NOT NULL,
	"new_highs" integer NOT NULL,
	"new_lows" integer NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid
);
