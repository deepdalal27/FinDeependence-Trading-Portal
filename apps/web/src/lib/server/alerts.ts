import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_ALERT_SETTINGS, VOLUME_MULTIPLE_RANGE, alertSettingsFrom, type AlertSettings } from "@fd/quant";
import type { Db } from "./types";
import type { Result } from "./userdata";

/**
 * Alerts (Phase 8b) for the pages: the alerts the scheduled checks stored (after the daily load, and during the
 * session), the switches in Settings, and when the checks and the Telegram message last ran. The alerts themselves are
 * written by those jobs (apps/ingest), never here: the site's database login may only mark them read.
 */

async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  return ((await db.execute(query)) as unknown as { rows: T[] }).rows;
}

const ok = (message: string): Result => ({ ok: true, message });

const utc = (col: string) => sql.raw(`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);

function pgCode(e: unknown): string | undefined {
  const err = e as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = err?.code ?? err?.cause?.code;
  return typeof code === "string" ? code : undefined;
}

/** How far back the Alerts page goes, and at most how many it lists. */
export const ALERT_DAYS = 90;
export const ALERT_LIMIT = 300;

/** True once the daily load has added the alert tables (a new deploy can come before it). */
export async function alertTablesReady(db: Db): Promise<boolean> {
  const [r] = await rows<{ ready: boolean }>(db, sql`select to_regclass('public.alert_events') is not null as "ready"`);
  return !!r?.ready;
}

/**
 * Alerts not marked read among those the Alerts page lists, for the badge in the menu. Null where the alert tables
 * do not exist yet, or where the count fails: every page shows the badge, so a failure here must not break a page.
 */
export async function countUnreadAlerts(db: Db): Promise<number | null> {
  try {
    const [r] = await rows<{ n: number }>(db, sql`
      select count(*)::int as "n" from alert_events
      where read_at is null and session >= (select max(session) from alert_events) - ${ALERT_DAYS}::int`);
    return r?.n ?? 0;
  } catch (e) {
    const code = pgCode(e);
    if (code !== "42P01") console.error("[alerts] unread count failed:", code ?? (e instanceof Error ? e.name : ""));
    return null;
  }
}

export interface AlertRow {
  id: number;
  session: string;
  kind: string;
  symbol: string | null;
  name: string | null;
  source: "HOLDING" | "WATCHLIST" | "MARKET";
  severity: 0 | 1 | 2;
  title: string;
  message: string;
  detail: Record<string, unknown>;
  /** ISO UTC. */
  createdAt: string;
  read: boolean;
  sentByTelegram: boolean;
}

/** The alerts of the last `ALERT_DAYS` days, newest session first and the most important first within it. */
export async function getAlerts(db: Db): Promise<AlertRow[]> {
  return rows<AlertRow>(db, sql`
    select a.id, a.session::text as "session", a.kind, a.symbol, nm.name, a.source, a.severity, a.title, a.message, a.detail,
      ${utc("a.created_at")} as "createdAt", a.read_at is not null as "read", a.notified_at is not null as "sentByTelegram"
    from alert_events a
    left join lateral (select ic.name from instrument_classifications ic where ic.symbol = a.symbol order by ic.valid_from desc limit 1) nm on true
    where a.session >= (select max(session) from alert_events) - ${ALERT_DAYS}::int
    order by a.session desc, a.severity desc, a.id
    limit ${ALERT_LIMIT}`);
}

export async function markAllAlertsRead(db: Db): Promise<Result> {
  const done = await rows<{ id: number }>(db, sql`update alert_events set read_at = now() where read_at is null returning id`);
  return ok(done.length ? `Marked ${done.length} alert${done.length === 1 ? "" : "s"} read.` : "There were no unread alerts.");
}

// ---------------------------------------------------------------- settings

export async function getAlertSettings(db: Db): Promise<{ settings: AlertSettings; saved: boolean }> {
  const [r] = await rows<{ value: unknown }>(db, sql`select value from user_settings where key = 'alerts'`);
  return { settings: alertSettingsFrom(r?.value ?? null), saved: !!r };
}

const SWITCHES = ["stopsAndTargets", "watchLevels", "callChanges", "regime", "breakouts", "unusualVolume", "duringSession", "telegram"] as const;
/** A checkbox sends "on" when ticked and nothing when not. */
const tick = z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean());

export const alertSettingsInput = z.object({
  ...Object.fromEntries(SWITCHES.map((k) => [k, tick])) as Record<(typeof SWITCHES)[number], typeof tick>,
  volumeMultiple: z.preprocess(
    (v) => (v == null || String(v).trim() === "" ? undefined : Number(String(v).replace(/[×x\s]/gi, ""))),
    z
      .number({ error: "Enter the volume multiple." })
      .refine(Number.isFinite, "The volume multiple must be a number.")
      .refine((x) => x >= VOLUME_MULTIPLE_RANGE.min && x <= VOLUME_MULTIPLE_RANGE.max, `The volume multiple must be between ${VOLUME_MULTIPLE_RANGE.min} and ${VOLUME_MULTIPLE_RANGE.max}.`),
  ),
});

export async function saveAlertSettings(db: Db, input: AlertSettings): Promise<Result> {
  const value: AlertSettings = alertSettingsFrom(input);
  await rows(db, sql`
    insert into user_settings (key, value) values ('alerts', ${JSON.stringify(value)}::jsonb)
    on conflict (key) do update set value = excluded.value, updated_at = now()`);
  return ok("Saved the alert settings. They apply from the next check.");
}

export const ALERT_FIELDS = [...SWITCHES, "volumeMultiple"] as const;
export { DEFAULT_ALERT_SETTINGS };

// ---------------------------------------------------------------- when the checks ran

/** What the last Telegram step did; "failed": Telegram could not be reached or refused (the next load tries again). */
export type TelegramOutcome = "sent" | "nothing new" | "off" | "not set up" | "failed";

export interface AlertRuns {
  /** When the alert checks after the daily load last finished (ISO UTC). */
  checkedAt: string | null;
  /** When a check during the session last finished (ISO UTC). */
  liveCheckedAt: string | null;
  /** The last Telegram step: what happened and when (ISO UTC). */
  telegram: TelegramOutcome | null;
  telegramAt: string | null;
  /** When a Telegram message last went out (ISO UTC). */
  lastSentAt: string | null;
}

const OUTCOME: Record<string, TelegramOutcome> = { "1": "sent", "0": "nothing new", "-1": "off", "-2": "not set up", failed: "failed" };

export async function getAlertRuns(db: Db): Promise<AlertRuns> {
  const [r] = await rows<{ checkedAt: string | null; liveCheckedAt: string | null; telegram: string | null; telegramAt: string | null; lastSentAt: string | null }>(db, sql`
    select
      (select ${utc("max(finished_at)")} from ingestion_runs where kind = 'alerts' and status = 'SUCCEEDED') as "checkedAt",
      (select ${utc("max(finished_at)")} from ingestion_runs where kind = 'live-alerts' and status in ('SUCCEEDED', 'PARTIAL')) as "liveCheckedAt",
      n.telegram, n."telegramAt",
      (select ${utc("max(finished_at)")} from ingestion_runs where kind = 'notify' and status = 'SUCCEEDED' and stats->>'telegram' = '1') as "lastSentAt"
    from (select 1) one
    left join lateral (
      select case when status = 'SUCCEEDED' then stats->>'telegram' else 'failed' end as "telegram", ${utc("finished_at")} as "telegramAt"
      from ingestion_runs where kind = 'notify' and finished_at is not null
      order by finished_at desc limit 1) n on true`);
  return {
    checkedAt: r?.checkedAt ?? null,
    liveCheckedAt: r?.liveCheckedAt ?? null,
    telegram: r?.telegram != null ? (OUTCOME[r.telegram] ?? null) : null,
    telegramAt: r?.telegramAt ?? null,
    lastSentAt: r?.lastSentAt ?? null,
  };
}
