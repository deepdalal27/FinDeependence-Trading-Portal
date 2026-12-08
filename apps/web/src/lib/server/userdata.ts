import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { addDays, istDate } from "@fd/core";
import { DEFAULT_RISK_SETTINGS, buildLedger, type Recommendation, type RiskSettings, type ScalingEvent } from "@fd/quant";
import type { Db } from "./types";

/**
 * The user's own data (Phase 8): the trade ledger, stops and targets for holdings, watchlists and settings. Every
 * write is validated here; the server actions only check the session and call these. Plain functions on a database
 * handle, so they are tested against an in-memory Postgres.
 */

export type Result = { ok: true; message: string } | { ok: false; message: string };
const ok = (message: string): Result => ({ ok: true, message });
const fail = (message: string): Result => ({ ok: false, message });

/** Limits that keep one user's data, and the pages that read it, small. */
export const LIMITS = { trades: 5_000, watchlists: 30, itemsPerList: 200 } as const;

async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  return ((await db.execute(query)) as unknown as { rows: T[] }).rows;
}

// ---------------------------------------------------------------- validation

/** "nse:infy", " INFY.NS " and "infy" all mean INFY. */
export function normaliseSymbol(raw: string): string {
  return raw.trim().toUpperCase().replace(/^NSE:/, "").replace(/\.NS$/, "");
}

const symbol = z
  .string({ error: "Enter an NSE symbol such as INFY or M&M." })
  .transform(normaliseSymbol)
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9&_-]{0,19}$/, "Enter an NSE symbol such as INFY or M&M."));

/** A number from a form field: "1,50,000" and "₹ 1500.50" are read as numbers; an empty field is undefined. */
const toNumber = (v: unknown) => {
  if (v == null) return undefined;
  const s = String(v).replace(/[₹,\s]/g, "");
  return s === "" ? undefined : Number(s);
};

const numberIn = (label: string, opts: { min: number; max: number; integer?: boolean }) =>
  z
    .number({ error: (iss) => (iss.input === undefined ? `Enter the ${label.toLowerCase()}.` : `${label} must be a number.`) })
    .refine(Number.isFinite, `${label} must be a number.`)
    .refine((x) => x >= opts.min && x <= opts.max, `${label} must be between ${opts.min.toLocaleString("en-IN")} and ${opts.max.toLocaleString("en-IN")}.`)
    .refine((x) => !opts.integer || Number.isInteger(x), `${label} must be a whole number.`);

const formNumber = (label: string, opts: { min: number; max: number; integer?: boolean }) => z.preprocess(toNumber, numberIn(label, opts));
/** May be left empty (undefined); the preprocessing runs first, so an empty field is accepted, not an error. */
const optionalNumber = (label: string, opts: { min: number; max: number }) => z.preprocess(toNumber, numberIn(label, opts).optional());

const tradeDate = z
  .string({ error: "Enter the trade date." })
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the trade date.")
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, "Enter a real date.")
  .refine((d) => d >= "2000-01-01", "Trades before 2000 are not supported.")
  .refine((d) => d <= istDate(new Date()), "A trade date cannot be in the future.");

const note = z
  .string()
  .trim()
  .max(200, "Keep the note under 200 characters.")
  .optional()
  .transform((s) => (s ? s : null));

export const tradeInput = z.object({
  symbol,
  side: z.enum(["BUY", "SELL"], { error: "Choose buy or sell." }),
  date: tradeDate,
  quantity: formNumber("Quantity", { min: 1, max: 100_000_000, integer: true }),
  price: formNumber("Price", { min: 0.01, max: 10_000_000 }),
  charges: optionalNumber("Charges", { min: 0, max: 10_000_000 }).transform((x) => x ?? 0),
  note,
});
export type TradeInput = z.infer<typeof tradeInput>;

export const planInput = z
  .object({
    symbol,
    stop: optionalNumber("Stop", { min: 0.01, max: 10_000_000 }),
    target: optionalNumber("Target", { min: 0.01, max: 10_000_000 }),
  })
  .refine((p) => p.stop == null || p.target == null || p.stop < p.target, { message: "The stop must be below the target." });

const listName = z.string().trim().min(1, "Name the list.").max(40, "Keep the name under 40 characters.");

export const itemAlertsInput = z
  .object({
    watchlistId: z.coerce.number().int().positive(),
    symbol,
    above: optionalNumber("Alert above", { min: 0.01, max: 10_000_000 }),
    below: optionalNumber("Alert below", { min: 0.01, max: 10_000_000 }),
  })
  .refine((p) => p.above == null || p.below == null || p.below < p.above, { message: "The lower alert must be below the upper one." });

/**
 * The limits the portfolio is checked against. Risk per trade and the traded-value cap size new positions; no page
 * sizes positions yet, so the settings form leaves them out and they keep their stored or default values.
 */
export const riskInput = z.object({
  capital: formNumber("Capital", { min: 10_000, max: 100_000_000_000 }),
  riskPerTradePct: optionalNumber("Risk per trade", { min: 0.05, max: 10 }),
  maxPositionPct: formNumber("Largest position", { min: 1, max: 100 }),
  maxSectorPct: formNumber("Largest sector", { min: 5, max: 100 }),
  maxParticipationPct: optionalNumber("Share of daily traded value", { min: 0.01, max: 100 }),
  maxOpenRiskPct: formNumber("Total risk to stops", { min: 0.1, max: 100 }),
  dailyLossLimitPct: formNumber("Daily loss limit", { min: 0.1, max: 50 }),
  maxDrawdownPct: formNumber("Drawdown limit", { min: 1, max: 90 }),
  highCorrelation: formNumber("High correlation", { min: 0.3, max: 0.99 }),
});

/** The first problem with a form, in words. */
export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form.";
}

// ---------------------------------------------------------------- reads shared by the writes

/** A stock the portal has data for: scored, classified or listed. */
export async function knownSymbol(db: Db, s: string): Promise<boolean> {
  const [r] = await rows<{ known: boolean }>(db, sql`
    select exists (select 1 from stock_scores where symbol = ${s})
      or exists (select 1 from instrument_classifications where symbol = ${s})
      or exists (select 1 from instruments where symbol = ${s}) as "known"`);
  return !!r?.known;
}

/** The latest analysed session, or null before the first analytics run. */
export async function latestSessionOrNull(db: Db): Promise<string | null> {
  const [r] = await rows<{ d: string | null }>(db, sql`select max(date)::text as "d" from stock_scores`);
  return r?.d ?? null;
}

/** The latest analysed session: price levels entered now are in its prices (today before any analytics run). */
export async function latestSession(db: Db): Promise<string> {
  return (await latestSessionOrNull(db)) ?? istDate(new Date());
}

const unknown = (s: string) => fail(`${s} is not a stock the portal has data for. Check the NSE symbol.`);

// ---------------------------------------------------------------- trades and plans

export async function addTrade(db: Db, input: TradeInput): Promise<Result> {
  if (!(await knownSymbol(db, input.symbol))) return unknown(input.symbol);
  const [{ n } = { n: 0 }] = await rows<{ n: number }>(db, sql`select count(*)::int as "n" from portfolio_trades`);
  if (n >= LIMITS.trades) return fail(`The ledger holds at most ${LIMITS.trades.toLocaleString("en-IN")} trades.`);
  await rows(db, sql`
    insert into portfolio_trades (symbol, side, trade_date, quantity, price, charges, note)
    values (${input.symbol}, ${input.side}, ${input.date}, ${input.quantity}, ${input.price}, ${input.charges}, ${input.note})`);
  return ok(`Added: ${input.side === "BUY" ? "bought" : "sold"} ${input.quantity.toLocaleString("en-IN")} ${input.symbol} on ${input.date}.`);
}

export async function deleteTrade(db: Db, id: number): Promise<Result> {
  if (!Number.isInteger(id) || id <= 0) return fail("No such trade.");
  const gone = await rows<{ id: number }>(db, sql`delete from portfolio_trades where id = ${id} returning id`);
  return gone.length ? ok("Trade deleted.") : fail("That trade was already deleted.");
}

/** Sets or clears a holding's stop and target, in the prices of the latest session. */
export async function setPlan(db: Db, input: z.infer<typeof planInput>): Promise<Result> {
  if (input.stop == null && input.target == null) {
    await rows(db, sql`delete from holding_plans where symbol = ${input.symbol}`);
    return ok(`Cleared the stop and target of ${input.symbol}.`);
  }
  const basisDate = await latestSession(db);
  await rows(db, sql`
    insert into holding_plans (symbol, stop, target, basis_date) values (${input.symbol}, ${input.stop ?? null}, ${input.target ?? null}, ${basisDate})
    on conflict (symbol) do update set stop = excluded.stop, target = excluded.target, basis_date = excluded.basis_date, updated_at = now()`);
  return ok(`Saved the stop and target of ${input.symbol}.`);
}

// ---------------------------------------------------------------- watchlists

export async function createWatchlist(db: Db, rawName: string): Promise<Result & { id?: number }> {
  const name = listName.safeParse(rawName);
  if (!name.success) return fail(firstIssue(name.error));
  const [{ n } = { n: 0 }] = await rows<{ n: number }>(db, sql`select count(*)::int as "n" from watchlists`);
  if (n >= LIMITS.watchlists) return fail(`At most ${LIMITS.watchlists} watchlists.`);
  const made = await rows<{ id: number }>(db, sql`insert into watchlists (name) values (${name.data}) on conflict (name) do nothing returning id`);
  return made[0] ? { ...ok(`Created the list ${name.data}.`), id: made[0].id } : fail(`There is already a list called ${name.data}.`);
}

export async function renameWatchlist(db: Db, id: number, rawName: string): Promise<Result> {
  const name = listName.safeParse(rawName);
  if (!name.success) return fail(firstIssue(name.error));
  try {
    const done = await rows<{ id: number }>(db, sql`update watchlists set name = ${name.data} where id = ${id} returning id`);
    return done.length ? ok(`Renamed the list to ${name.data}.`) : fail("No such list.");
  } catch (e) {
    if (isUniqueViolation(e)) return fail(`There is already a list called ${name.data}.`);
    throw e;
  }
}

export async function deleteWatchlist(db: Db, id: number): Promise<Result> {
  const gone = await rows<{ name: string }>(db, sql`delete from watchlists where id = ${id} returning name`);
  return gone[0] ? ok(`Deleted the list ${gone[0].name}.`) : fail("That list was already deleted.");
}

export async function addToWatchlist(db: Db, watchlistId: number, rawSymbol: string): Promise<Result> {
  const s = symbol.safeParse(rawSymbol);
  if (!s.success) return fail(firstIssue(s.error));
  const [list] = await rows<{ name: string; n: number }>(db, sql`
    select name, (select count(*)::int from watchlist_items where watchlist_id = ${watchlistId}) as "n" from watchlists where id = ${watchlistId}`);
  if (!list) return fail("No such list.");
  if (list.n >= LIMITS.itemsPerList) return fail(`A list holds at most ${LIMITS.itemsPerList} stocks.`);
  if (!(await knownSymbol(db, s.data))) return unknown(s.data);
  const added = await rows<{ symbol: string }>(db, sql`
    insert into watchlist_items (watchlist_id, symbol) values (${watchlistId}, ${s.data}) on conflict do nothing returning symbol`);
  return added.length ? ok(`Added ${s.data} to ${list.name}.`) : fail(`${s.data} is already on ${list.name}.`);
}

export async function removeFromWatchlist(db: Db, watchlistId: number, rawSymbol: string): Promise<Result> {
  const s = normaliseSymbol(rawSymbol);
  const gone = await rows<{ symbol: string }>(db, sql`delete from watchlist_items where watchlist_id = ${watchlistId} and symbol = ${s} returning symbol`);
  return gone.length ? ok(`Removed ${s}.`) : fail(`${s} was not on the list.`);
}

/** Sets or clears the price-alert levels of a stock on a list, in the prices of the latest session. */
export async function setItemAlerts(db: Db, input: z.infer<typeof itemAlertsInput>): Promise<Result> {
  const basisDate = input.above == null && input.below == null ? null : await latestSession(db);
  const done = await rows<{ symbol: string }>(db, sql`
    update watchlist_items set alert_above = ${input.above ?? null}, alert_below = ${input.below ?? null}, basis_date = ${basisDate}
    where watchlist_id = ${input.watchlistId} and symbol = ${input.symbol} returning symbol`);
  if (!done.length) return fail(`${input.symbol} is not on that list.`);
  return ok(basisDate ? `Saved the alert levels of ${input.symbol}.` : `Cleared the alert levels of ${input.symbol}.`);
}

// ---------------------------------------------------------------- settings

export async function getRiskSettings(db: Db): Promise<{ settings: RiskSettings; saved: boolean }> {
  const [r] = await rows<{ value: Partial<RiskSettings> }>(db, sql`select value from user_settings where key = 'risk'`);
  return { settings: { ...DEFAULT_RISK_SETTINGS, ...(r?.value ?? {}) }, saved: !!r };
}

/** Saves the given limits over the stored ones (or the defaults). */
export async function saveRiskSettings(db: Db, input: Partial<RiskSettings>): Promise<Result> {
  const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v != null)) as Partial<RiskSettings>;
  const settings: RiskSettings = { ...(await getRiskSettings(db)).settings, ...given };
  await rows(db, sql`
    insert into user_settings (key, value) values ('risk', ${JSON.stringify(settings)}::jsonb)
    on conflict (key) do update set value = excluded.value, updated_at = now()`);
  return ok("Saved the risk settings.");
}

export async function resetRiskSettings(db: Db): Promise<Result> {
  await rows(db, sql`delete from user_settings where key = 'risk'`);
  return ok("Risk settings are back to the defaults.");
}

function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  return code === "23505";
}

// ---------------------------------------------------------------- reads for the pages

export interface TradeRow {
  id: number;
  symbol: string;
  side: "BUY" | "SELL";
  date: string;
  quantity: number;
  price: number;
  charges: number;
  note: string | null;
}

export async function getTrades(db: Db): Promise<TradeRow[]> {
  return rows<TradeRow>(db, sql`
    select id, symbol, side, trade_date::text as "date", quantity, price, charges, note
    from portfolio_trades order by trade_date, id limit ${LIMITS.trades}`);
}

export interface PlanRow {
  symbol: string;
  stop: number | null;
  target: number | null;
  basisDate: string;
}

export async function getPlans(db: Db): Promise<PlanRow[]> {
  return rows<PlanRow>(db, sql`select symbol, stop, target, basis_date::text as "basisDate" from holding_plans order by symbol`);
}

/** Splits and bonuses of the given stocks (factor other than 1), by stock. */
export async function getScalingEvents(db: Db, symbols: readonly string[]): Promise<Map<string, ScalingEvent[]>> {
  const out = new Map<string, ScalingEvent[]>();
  if (!symbols.length) return out;
  const r = await rows<ScalingEvent & { symbol: string }>(db, sql`
    select symbol, ex_date::text as "exDate", adjustment_factor as "adjustmentFactor" from corporate_actions
    where symbol in (${sql.join(symbols.map((s) => sql`${s}`), sql`, `)}) and action_type in ('SPLIT', 'BONUS') and adjustment_factor <> 1
    order by symbol, ex_date`);
  for (const e of r) {
    const list = out.get(e.symbol) ?? [];
    list.push({ exDate: e.exDate, adjustmentFactor: e.adjustmentFactor });
    out.set(e.symbol, list);
  }
  return out;
}

export type Close = { date: string; close: number };

/** The sessions of one stock's closes to read: from `from`, to `to` (null: the latest). */
export interface CloseWindow {
  symbol: string;
  from: string;
  to: string | null;
}

/** Unadjusted closes (EQ series) of each stock over its own window, oldest first: only what the pages use is read. */
export async function getCloseWindows(db: Db, windows: readonly CloseWindow[]): Promise<Map<string, Close[]>> {
  const out = new Map<string, Close[]>();
  if (!windows.length) return out;
  const r = await rows<Close & { symbol: string }>(db, sql`
    select b.symbol, b.date::text as "date", b.close
    from daily_bars b
    join (values ${sql.join(windows.map((w) => sql`(${w.symbol}::text, ${w.from}::date, ${w.to}::date)`), sql`, `)}) as w(symbol, d0, d1)
      on b.symbol = w.symbol and b.date >= w.d0 and (w.d1 is null or b.date <= w.d1)
    where b.series = 'EQ'
    order by b.symbol, b.date`);
  for (const b of r) {
    const list = out.get(b.symbol) ?? [];
    list.push({ date: b.date, close: b.close });
    out.set(b.symbol, list);
  }
  return out;
}

/** Nifty 50's closes from `from`: the benchmark, and the calendar of sessions. */
export async function getNiftyCloses(db: Db, from: string): Promise<Close[]> {
  return rows<Close>(db, sql`select date::text as "date", close from index_bars where index_name = 'Nifty 50' and date >= ${from} order by date`);
}

export interface StockFacts {
  symbol: string;
  name: string | null;
  sector: string | null;
  cap: string | null;
  swing: Recommendation | null;
  positional: Recommendation | null;
  /** The swing signal's stop (today's prices), a reference for holdings without their own. */
  signalStop: number | null;
}

/** Name, sector, size and current calls of the given stocks. */
export async function getStockFacts(db: Db, symbols: readonly string[]): Promise<Map<string, StockFacts>> {
  if (!symbols.length) return new Map();
  const r = await rows<StockFacts>(db, sql`
    select s.symbol, nm.name, coalesce(sc.sector, nm.sector) as "sector", coalesce(sc.market_cap_category, nm.cap) as "cap",
      sw.recommendation as "swing", po.recommendation as "positional", sw.stop as "signalStop"
    from unnest(array[${sql.join(symbols.map((s) => sql`${s}`), sql`, `)}]::text[]) as s(symbol)
    left join stock_scores sc on sc.symbol = s.symbol
    left join signals sw on sw.symbol = s.symbol and sw.horizon = 'SWING'
    left join signals po on po.symbol = s.symbol and po.horizon = 'POSITIONAL'
    left join lateral (select ic.name, ic.sector, ic.market_cap_category as cap from instrument_classifications ic where ic.symbol = s.symbol order by ic.valid_from desc limit 1) nm on true`);
  return new Map(r.map((x) => [x.symbol, x]));
}

export interface WatchItemRow {
  watchlistId: number;
  symbol: string;
  alertAbove: number | null;
  alertBelow: number | null;
  basisDate: string | null;
  addedAt: string;
}

export interface WatchlistRow {
  id: number;
  name: string;
  items: WatchItemRow[];
}

export async function getWatchlists(db: Db): Promise<WatchlistRow[]> {
  const [lists, items] = await Promise.all([
    rows<{ id: number; name: string }>(db, sql`select id, name from watchlists order by lower(name), id`),
    rows<WatchItemRow>(db, sql`
      select watchlist_id as "watchlistId", symbol, alert_above as "alertAbove", alert_below as "alertBelow", basis_date::text as "basisDate",
        to_char(added_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "addedAt"
      from watchlist_items order by symbol`),
  ]);
  return lists.map((l) => ({ ...l, items: items.filter((i) => i.watchlistId === l.id) }));
}

/** The last 23 closes of each stock up to `session` (a session and a month back), unadjusted. */
export async function getRecentCloses(db: Db, symbols: readonly string[], session: string): Promise<Map<string, Close[]>> {
  const out = new Map<string, Close[]>();
  if (!symbols.length) return out;
  const r = await rows<Close & { symbol: string }>(db, sql`
    select symbol, date::text as "date", close from (
      select symbol, date, close, row_number() over (partition by symbol order by date desc) as k
      from daily_bars where series = 'EQ' and date >= ${addDays(session, -45)} and date <= ${session}
        and symbol in (${sql.join(symbols.map((s) => sql`${s}`), sql`, `)})
    ) x where k <= 23 order by symbol, date`);
  for (const b of r) {
    const list = out.get(b.symbol) ?? [];
    list.push({ date: b.date, close: b.close });
    out.set(b.symbol, list);
  }
  return out;
}

/** True when the Phase 8 tables exist (the daily load applies migrations; a new deploy can come first). */
export async function userTablesReady(db: Db): Promise<boolean> {
  const [r] = await rows<{ ready: boolean }>(db, sql`select to_regclass('public.portfolio_trades') is not null and to_regclass('public.user_settings') is not null as "ready"`);
  return !!r?.ready;
}

// ---------------------------------------------------------------- everything a page needs

/** How far back the portfolio's value history goes. */
export const HISTORY_DAYS = 3 * 365;
/** Calendar days of closes read for current holdings: enough for the 120 sessions of the correlations. */
export const CORRELATION_DAYS = 200;

const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);

export interface PortfolioData {
  trades: TradeRow[];
  plans: PlanRow[];
  events: Map<string, ScalingEvent[]>;
  /** Unadjusted closes, each stock over the sessions it was held (and the last 200 days for current holdings). */
  closes: Map<string, Close[]>;
  /** Nifty 50 from the start of the value history: the benchmark and the calendar of sessions. */
  nifty: Close[];
  facts: Map<string, StockFacts>;
  settings: RiskSettings;
  settingsSaved: boolean;
  /** The latest analysed session. */
  session: string | null;
  /** Where the value history starts: the first trade, or HISTORY_DAYS before the latest session. */
  historyFrom: string | null;
}

/**
 * The reads behind the portfolio page. The ledger is built first, so each stock's closes are read only over the
 * sessions it was held: the free database plan meters network transfer.
 */
export async function readPortfolioData(db: Db, today: string = istDate(new Date())): Promise<PortfolioData> {
  const [trades, plans, risk, session] = await Promise.all([getTrades(db), getPlans(db), getRiskSettings(db), latestSessionOrNull(db)]);
  const ref = session ?? today;
  const symbols = [...new Set(trades.map((t) => t.symbol))].sort();
  const events = await getScalingEvents(db, symbols);
  const open = new Set(buildLedger(trades, events).open.map((o) => o.symbol));
  const first = trades.reduce<string | null>((m, t) => (m == null || t.date < m ? t.date : m), null);
  const historyFrom = first ? maxDate(first, addDays(ref, -HISTORY_DAYS)) : null;
  const windows: CloseWindow[] = symbols.map((symbol) => {
    const own = trades.filter((t) => t.symbol === symbol).map((t) => t.date).sort();
    const from = maxDate(own[0]!, historyFrom!);
    return open.has(symbol)
      ? { symbol, from: minDate(from, addDays(ref, -CORRELATION_DAYS)), to: null }
      : { symbol, from, to: own.at(-1)! };
  });
  const [closes, nifty, facts] = await Promise.all([
    getCloseWindows(db, windows.filter((w) => w.to == null || w.from <= w.to)),
    historyFrom ? getNiftyCloses(db, historyFrom) : Promise.resolve([]),
    getStockFacts(db, symbols),
  ]);
  return { trades, plans, events, closes, nifty, facts, settings: risk.settings, settingsSaved: risk.saved, session, historyFrom };
}

export interface WatchlistData {
  lists: WatchlistRow[];
  /** The last 23 closes of every stock on a list, unadjusted. */
  recent: Map<string, Close[]>;
  events: Map<string, ScalingEvent[]>;
  facts: Map<string, StockFacts>;
  session: string | null;
}

export async function readWatchlistData(db: Db, today: string = istDate(new Date())): Promise<WatchlistData> {
  const [lists, session] = await Promise.all([getWatchlists(db), latestSessionOrNull(db)]);
  const symbols = [...new Set(lists.flatMap((l) => l.items.map((i) => i.symbol)))].sort();
  const [recent, events, facts] = await Promise.all([getRecentCloses(db, symbols, session ?? today), getScalingEvents(db, symbols), getStockFacts(db, symbols)]);
  return { lists, recent, events, facts, session };
}
