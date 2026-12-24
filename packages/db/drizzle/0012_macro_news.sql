CREATE TABLE "macro_points" (
	"series" text NOT NULL,
	"date" date NOT NULL,
	"value" double precision NOT NULL,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid,
	CONSTRAINT "macro_points_series_date_pk" PRIMARY KEY("series","date")
);
--> statement-breakpoint
CREATE TABLE "news_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"domain" text NOT NULL,
	"outlet" text NOT NULL,
	"title" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"macro" boolean DEFAULT false NOT NULL,
	"source" text NOT NULL,
	"tool" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"exchange_ts" timestamp with time zone,
	"run_id" uuid,
	CONSTRAINT "news_items_url_unique" UNIQUE("url")
);
--> statement-breakpoint
CREATE TABLE "news_mentions" (
	"news_id" integer NOT NULL,
	"symbol" text NOT NULL,
	"adverse" text,
	CONSTRAINT "news_mentions_news_id_symbol_pk" PRIMARY KEY("news_id","symbol")
);
--> statement-breakpoint
ALTER TABLE "news_mentions" ADD CONSTRAINT "news_mentions_news_id_news_items_id_fk" FOREIGN KEY ("news_id") REFERENCES "public"."news_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "news_items_published_idx" ON "news_items" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "news_mentions_symbol_idx" ON "news_mentions" USING btree ("symbol");--> statement-breakpoint
-- The web app's role only reads macro readings and headlines. Skipped where the role does not exist (tests, CI, local).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fd_web') THEN
    GRANT SELECT ON TABLE "macro_points", "news_items", "news_mentions" TO fd_web;
  END IF;
END $$;
