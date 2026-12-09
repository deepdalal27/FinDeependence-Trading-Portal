/**
 * Alerts (Phase 8b), the last steps of the daily load: check the user's holdings, plans and watchlists, and the
 * market, against the latest analysed session (`runAlerts`), then send the new alerts by Telegram where the bot is
 * set up (`runNotify`). Rules and their noise limits: packages/quant/src/alerts.
 *
 * The repository is public and so are its Actions logs: what these steps return (and the daily load prints) is
 * counts only, never a symbol, a level or an alert's text. The alerts themselves stay in the database.
 */
import { addDays, type IsoDate } from "@fd/core";
import { adjustPriceBars } from "@fd/data";
import {
  latestScoredSession, markAlertsSent, readAlertState, readAlertSubjects, readEquityBars, readRegimeChange, readScalingActions, readSessionCalls,
  readUnsentAlerts, saveAlerts, schema, type Db, type StoredAlert,
} from "@fd/db";
import { adjustLevel, alertSettingsFrom, buildLedger, evaluateAlerts, isLiveAlertKey, type AlertSettings, type ScalingEvent } from "@fd/quant";
import { eq } from "drizzle-orm";
import { inRun, type JobDeps } from "./jobs.js";

/** Calendar days of bars read per stock: a year for the 52-week levels, with room for holidays. */
const BAR_DAYS = 400;

export interface AlertsRun {
  runId: string;
  status: string;
  /** The session checked (null before the first analytics run). */
  session: IsoDate | null;
  /** Alerts stored by this run. */
  newAlerts: number;
}

export interface AlertSubjects {
  settings: AlertSettings;
  /** Open holdings, with the user's stop and target in today's share terms. */
  holdings: Array<{ symbol: string; stop: number | null; target: number | null }>;
  /** Watchlist entries, with their levels in today's share terms. */
  watch: Array<{ listId: number; listName: string; symbol: string; above: number | null; below: number | null }>;
  /** Every stock held or watched, sorted. */
  symbols: string[];
  /** The stock's splits and bonuses that count (see `upTo`). */
  scaling: (symbol: string) => ScalingEvent[];
}

/**
 * The user's alert settings, open holdings and watchlist entries, with every level in today's share terms (a stop
 * set before a 1:2 split is halved). With `upTo`, only splits and bonuses up to that date count: a check during the
 * session must not apply one that goes ex tomorrow.
 */
export async function readSubjects(db: Db, upTo?: IsoDate): Promise<AlertSubjects> {
  const { trades, plans, watch, settings: stored } = await readAlertSubjects(db);
  const settings = alertSettingsFrom(stored);
  const symbols = [...new Set([...trades.map((t) => t.symbol), ...watch.map((w) => w.symbol)])].sort();
  const actions = await readScalingActions(db, symbols);
  const scaling = (s: string): ScalingEvent[] => (actions.get(s) ?? []).filter((e) => upTo == null || e.exDate <= upTo);

  // open holdings in today's share terms, with the user's stop and target in today's prices
  const ledger = buildLedger(trades, new Map(symbols.map((s) => [s, scaling(s)])));
  const planOf = new Map(plans.map((p) => [p.symbol, p]));
  const level = (v: number | null, basis: IsoDate | null, s: string) => (v == null ? null : basis ? adjustLevel(v, basis, scaling(s)) : v);
  const holdings = ledger.open.map((p) => {
    const plan = planOf.get(p.symbol);
    return { symbol: p.symbol, stop: level(plan?.stop ?? null, plan?.basisDate ?? null, p.symbol), target: level(plan?.target ?? null, plan?.basisDate ?? null, p.symbol) };
  });
  const watching = watch.map((w) => ({ listId: w.listId, listName: w.listName, symbol: w.symbol, above: level(w.above, w.basisDate, w.symbol), below: level(w.below, w.basisDate, w.symbol) }));
  return { settings, holdings, watch: watching, symbols: [...new Set([...holdings.map((h) => h.symbol), ...watching.map((w) => w.symbol)])].sort(), scaling };
}

/** Checks every alert rule against the latest analysed session and stores what fired. */
export async function runAlerts(deps: JobDeps): Promise<AlertsRun> {
  let session: IsoDate | null = null;
  let newAlerts = 0;
  const run = await inRun(deps, "alerts", {}, async (runId, stats) => {
    const db = deps.db;
    session = await latestScoredSession(db);
    if (!session) {
      stats.skipped = 1;
      return;
    }
    const { settings, holdings, watch: watching, symbols: subjects, scaling: events } = await readSubjects(db);
    const raw = await readEquityBars(db, subjects, addDays(session, -BAR_DAYS), session);
    const bars = new Map([...raw].map(([s, list]) => [s, adjustPriceBars(list, events(s))]));
    const result = evaluateAlerts({
      session, settings, holdings, watch: watching, bars,
      calls: await readSessionCalls(db, session, subjects),
      regime: await readRegimeChange(db, session),
      state: await readAlertState(db),
    });
    ({ inserted: newAlerts } = await saveAlerts(db, { session, runId, ...result }));
    // counts that say nothing about what is held or watched: `pnpm ingest quality` prints them in the public log
    stats.newAlerts = newAlerts;
    stats.notChecked = result.stale.length;
  });
  return { runId: run.runId, status: run.status, session, newAlerts };
}

// ---------------------------------------------------------------- Telegram

export interface TelegramConfig {
  token: string;
  chatId: string;
}

/** The bot's settings from the environment (GitHub secrets TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID), or null. */
export function telegramFromEnv(env: NodeJS.ProcessEnv = process.env): TelegramConfig | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  return token && chatId ? { token, chatId } : null;
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Telegram's limit is 4,096 characters a message; this leaves room. */
const MAX_CHARS = 3800;
const MAX_LINES = 20;

/**
 * Sends one plain-text message. A failure says only what Telegram answered: never the token, which is part of the
 * address.
 */
export async function sendTelegram(cfg: TelegramConfig, text: string, fetchFn: Fetch = fetch as unknown as Fetch): Promise<void> {
  let res: Awaited<ReturnType<Fetch>>;
  try {
    res = await fetchFn(`https://api.telegram.org/bot${cfg.token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: cfg.chatId, text, disable_web_page_preview: true }),
    });
  } catch {
    throw new Error("Telegram could not be reached");
  }
  const body = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
  if (!res.ok || !body?.ok) throw new Error(`Telegram refused the message (HTTP ${res.status}${body?.description ? `: ${body.description}` : ""})`);
}

/** Red: act on it; yellow: worth a look; white: for information. */
const MARK: Record<number, string> = { 2: "🔴", 1: "🟡", 0: "⚪" };

const SHORT_DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const shortDate = (d: IsoDate) => SHORT_DATE.format(new Date(`${d}T00:00:00Z`));

/**
 * The message for a batch of alerts: a heading, one line each (most important first), and where to see them all. The
 * heading and the last line say whether the alerts come from the closing prices, from NSE's live prices during the
 * session, or from both.
 */
export function alertMessage(alerts: readonly StoredAlert[], webUrl?: string | null): string {
  const sessions = [...new Set(alerts.map((a) => a.session))].sort();
  const when = sessions.length === 1 ? shortDate(sessions[0]!) : `${shortDate(sessions[0]!)} to ${shortDate(sessions.at(-1)!)}`;
  const live = alerts.filter((a) => isLiveAlertKey(a.key)).length;
  const allLive = live === alerts.length;
  const head = `FinDeependence: ${alerts.length} new alert${alerts.length === 1 ? "" : "s"}, ${allLive ? `during the session of ${when}` : live === 0 ? `close of ${when}` : when}`;
  const lines: string[] = [];
  let used = head.length;
  for (const a of alerts) {
    const line = `${MARK[a.severity] ?? "🟡"} ${a.title}. ${a.message}`;
    if (lines.length >= MAX_LINES || used + line.length + 2 > MAX_CHARS) break;
    lines.push(line);
    used += line.length + 2;
  }
  const more = alerts.length - lines.length;
  const tail = [
    more > 0 ? `${more} more on the Alerts page.` : null,
    webUrl ? `${webUrl.replace(/\/+$/, "")}/alerts` : null,
    `${allLive ? "NSE's live prices, delayed 1–3 minutes" : live === 0 ? "End-of-day data" : "End-of-day data and NSE's live prices (delayed 1–3 minutes)"}; research only, not investment advice.`,
  ].filter(Boolean);
  return [head, "", ...lines.flatMap((l) => [l, ""]), ...tail].join("\n").trim();
}

export const TEST_MESSAGE =
  "FinDeependence: Telegram alerts are connected. During market hours, a stop, target, watchlist level or entry zone reached at NSE's live prices (delayed 1–3 minutes) arrives here, checked about every 15 minutes. After each daily load (weekdays after 20:47 IST), the alerts on the closing prices arrive too. Research only, not investment advice.";

export interface NotifyRun {
  /** sent, nothing new, off (switched off in Settings), not set up (no bot secrets). */
  telegram: "sent" | "nothing new" | "off" | "not set up";
  sent: number;
}

/** How far back unsent alerts are still sent: older ones (from before the bot was set up, say) stay in the portal only. */
const SEND_WINDOW_DAYS = 3;

/** Sends the alerts not yet sent, in one message, and marks them sent. */
export async function runNotify(deps: JobDeps, opts: { telegram: TelegramConfig | null; webUrl?: string | null; fetch?: Fetch }): Promise<NotifyRun> {
  let outcome: NotifyRun = { telegram: "not set up", sent: 0 };
  await inRun(deps, "notify", {}, async (_runId, stats) => {
    const db = deps.db;
    const [s] = await db.select({ value: schema.userSettings.value }).from(schema.userSettings).where(eq(schema.userSettings.key, "alerts"));
    if (!alertSettingsFrom(s?.value ?? null).telegram) outcome = { telegram: "off", sent: 0 };
    else if (!opts.telegram) outcome = { telegram: "not set up", sent: 0 };
    else {
      const now = deps.now?.() ?? new Date();
      const since = new Date(now.getTime() - SEND_WINDOW_DAYS * 86_400_000).toISOString();
      const alerts = await readUnsentAlerts(db, since);
      if (!alerts.length) outcome = { telegram: "nothing new", sent: 0 };
      else {
        await sendTelegram(opts.telegram, alertMessage(alerts, opts.webUrl), opts.fetch);
        await markAlertsSent(db, alerts.map((a) => a.id));
        outcome = { telegram: "sent", sent: alerts.length };
      }
    }
    // the web app shows the last outcome (Settings): 1 sent, 0 nothing new, −1 off, −2 not set up
    stats.telegram = { sent: 1, "nothing new": 0, off: -1, "not set up": -2 }[outcome.telegram];
    stats.sent = outcome.sent;
  });
  return outcome;
}
