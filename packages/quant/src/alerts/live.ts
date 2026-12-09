/**
 * Alerts during the session: a holding's stop or target, a watchlist level, or a watched stock's buy entry zone,
 * reached at NSE's live price. That price comes from NSE's official cm-market feed, which is delayed 1–3 minutes, and
 * a scheduled job checks it about every 15 minutes in market hours (apps/ingest `live-alerts`); it is not tick data
 * and nothing watches every trade. The end-of-day checks (alerts.ts) still decide on the closing prices.
 *
 * How noise is kept down:
 * - A rule alerts at most once a session: its key is the rule and the session's date.
 * - Only a level first reached during the session counts. When the previous close was already at or beyond it, the
 *   end-of-day alerts have covered it, so nothing is sent.
 * - A price stamped on another day (a holiday, or a feed that has not started) is not checked, and neither is a
 *   stock without a previous close to compare with.
 * - One alert per stock for entry zones, however many of its buy calls (swing, positional) the price is in.
 */
import { formatInr, formatNumber, istClock, istDate, type IsoDate } from "@fd/core";
import { compareAlerts, type AlertEvent, type AlertKind, type AlertSettings, type AlertSource } from "./alerts.js";

/** The keys of alerts made during the session start with this; the end-of-day ones never do. */
export const LIVE_KEY_PREFIX = "LIVE:";
export const isLiveAlertKey = (key: string): boolean => key.startsWith(LIVE_KEY_PREFIX);

export interface LivePriceInput {
  /** The last traded price. */
  last: number;
  /** The previous session's close, in today's share terms: where the session started from. */
  prevClose: number | null;
  /** When NSE's feed stamped the price (ISO, UTC). */
  at: string | null;
}

/** A buy call's entry zone (swing or positional), in today's share terms. */
export interface LiveEntryZone {
  symbol: string;
  horizon: string;
  recommendation: string;
  /** The session whose close the call and its plan come from. */
  date: IsoDate;
  entryLow: number;
  entryHigh: number;
  stop: number | null;
  target1: number | null;
}

export interface LiveAlertInput {
  /** Today's date in IST: a price stamped on another date is not checked. */
  date: IsoDate;
  settings: AlertSettings;
  /** Open holdings, with the user's stop and target in today's share terms (null: none set). */
  holdings: ReadonlyArray<{ symbol: string; stop: number | null; target: number | null }>;
  /** Watchlist entries, with their levels in today's share terms (null: none set). */
  watch: ReadonlyArray<{ listId: number; listName: string; symbol: string; above: number | null; below: number | null }>;
  /** Entry zones of the buy calls on watched stocks. A stock that is held is left out: it has been bought. */
  entries?: readonly LiveEntryZone[];
  prices: ReadonlyMap<string, LivePriceInput>;
}

export interface LiveAlertResult {
  /** New alerts, most important first. */
  events: AlertEvent[];
  /** Stocks with a rule switched on that were checked at a price from today. */
  checked: string[];
  /** Stocks with a rule switched on but no usable price: none, one from another day, or no previous close. */
  notChecked: string[];
}

interface Usable {
  last: number;
  prevClose: number;
  at: string;
  time: string;
}

const HORIZON_WORD: Record<string, string> = { SWING: "swing", POSITIONAL: "positional" };
/** Shorter holding periods first. */
const HORIZON_ORDER: Record<string, number> = { SWING: 0, POSITIONAL: 1 };
const positive = (x: number | null | undefined): x is number => x != null && Number.isFinite(x) && x > 0;
const pctFrom = (value: number, base: number) => ((value - base) / base) * 100;
const signed = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${formatNumber(Math.abs(x), 1)}%`;

/** "12:52": the IST time of an instant. */
function istTime(at: Date): string {
  const { minutes } = istClock(at);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

const SHORT_DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const shortDate = (d: IsoDate) => SHORT_DATE.format(new Date(`${d}T00:00:00Z`));

export function evaluateLiveAlerts(input: LiveAlertInput): LiveAlertResult {
  const { date, settings } = input;
  const events: AlertEvent[] = [];
  if (!settings.duringSession) return { events, checked: [], notChecked: [] };

  const held = new Set(input.holdings.map((h) => h.symbol));
  const listsOf = new Map<string, string[]>();
  for (const w of input.watch) listsOf.set(w.symbol, [...new Set([...(listsOf.get(w.symbol) ?? []), w.listName])]);
  const entries = (input.entries ?? []).filter((e) => !held.has(e.symbol) && positive(e.entryLow) && positive(e.entryHigh) && e.entryLow <= e.entryHigh);

  // the stocks that need a price: only rules that are switched on
  const subjects = new Set<string>();
  if (settings.stopsAndTargets) for (const h of input.holdings) if (positive(h.stop) || positive(h.target)) subjects.add(h.symbol);
  if (settings.watchLevels) for (const w of input.watch) if (positive(w.above) || positive(w.below)) subjects.add(w.symbol);
  for (const e of entries) subjects.add(e.symbol);

  const prices = new Map<string, Usable>();
  const notChecked: string[] = [];
  for (const symbol of [...subjects].sort()) {
    const p = input.prices.get(symbol);
    const at = p?.at ? new Date(p.at) : null;
    if (!p || !positive(p.last) || !positive(p.prevClose) || !at || Number.isNaN(at.getTime()) || istDate(at) !== date) {
      notChecked.push(symbol);
      continue;
    }
    prices.set(symbol, { last: p.last, prevClose: p.prevClose, at: at.toISOString(), time: istTime(at) });
  }

  const priceAt = (p: Usable) => `${formatInr(p.last)} at ${p.time} IST (NSE live, delayed)`;
  const base = (p: Usable) => ({ live: true, price: p.last, at: p.at, prevClose: p.prevClose });
  const push = (kind: AlertKind, symbol: string, source: AlertSource, severity: 0 | 1 | 2, key: string, title: string, message: string, detail: Record<string, unknown>) =>
    events.push({ key: `${LIVE_KEY_PREFIX}${key}:${date}`, session: date, kind, symbol, source, severity, title, message, detail });

  // ---- a holding's stop and target: first reached during the session
  if (settings.stopsAndTargets) {
    for (const h of input.holdings) {
      const p = prices.get(h.symbol);
      if (!p) continue;
      if (positive(h.stop) && p.last <= h.stop && !(p.prevClose <= h.stop)) {
        const away = pctFrom(p.last, h.stop);
        push("STOP", h.symbol, "HOLDING", 2, `STOP:${h.symbol}`, `${h.symbol} fell to your stop during the session`,
          `${priceAt(p)}, at or below your stop of ${formatInr(h.stop)}${away < 0 ? ` (${signed(away)})` : ""}. Previous close ${formatInr(p.prevClose)}.`,
          { ...base(p), level: h.stop });
      }
      if (positive(h.target) && p.last >= h.target && !(p.prevClose >= h.target)) {
        const away = pctFrom(p.last, h.target);
        push("TARGET", h.symbol, "HOLDING", 1, `TARGET:${h.symbol}`, `${h.symbol} reached your target during the session`,
          `${priceAt(p)}, at or above your target of ${formatInr(h.target)}${away > 0 ? ` (${signed(away)})` : ""}. Previous close ${formatInr(p.prevClose)}.`,
          { ...base(p), level: h.target });
      }
    }
  }

  // ---- a watchlist's levels
  if (settings.watchLevels) {
    for (const w of input.watch) {
      const p = prices.get(w.symbol);
      if (!p) continue;
      const source: AlertSource = "WATCHLIST";
      if (positive(w.above) && p.last >= w.above && !(p.prevClose >= w.above)) {
        push("ABOVE", w.symbol, source, 1, `ABOVE:${w.listId}:${w.symbol}`, `${w.symbol} rose to your alert level during the session`,
          `${priceAt(p)}, at or above your level of ${formatInr(w.above)} on ${w.listName}. Previous close ${formatInr(p.prevClose)}.`,
          { ...base(p), level: w.above, listId: w.listId, listName: w.listName });
      }
      if (positive(w.below) && p.last <= w.below && !(p.prevClose <= w.below)) {
        push("BELOW", w.symbol, source, 1, `BELOW:${w.listId}:${w.symbol}`, `${w.symbol} fell to your alert level during the session`,
          `${priceAt(p)}, at or below your level of ${formatInr(w.below)} on ${w.listName}. Previous close ${formatInr(p.prevClose)}.`,
          { ...base(p), level: w.below, listId: w.listId, listName: w.listName });
      }
    }
  }

  // ---- a watched stock entering the entry zone of its buy call
  const zonesOf = new Map<string, LiveEntryZone[]>();
  for (const e of entries) zonesOf.set(e.symbol, [...(zonesOf.get(e.symbol) ?? []), e]);
  for (const [symbol, zones] of zonesOf) {
    const p = prices.get(symbol);
    if (!p) continue;
    const inside = (z: LiveEntryZone, x: number) => x >= z.entryLow && x <= z.entryHigh;
    const reached = zones.filter((z) => inside(z, p.last) && !inside(z, p.prevClose)).sort((a, b) => (HORIZON_ORDER[a.horizon] ?? 9) - (HORIZON_ORDER[b.horizon] ?? 9) || a.horizon.localeCompare(b.horizon));
    if (!reached.length) continue;
    const word = (z: LiveEntryZone) => HORIZON_WORD[z.horizon] ?? z.horizon.toLowerCase();
    const range = (z: LiveEntryZone) => `${formatInr(z.entryLow)} to ${formatInr(z.entryHigh)}`;
    const sameZone = reached.every((z) => z.entryLow === reached[0]!.entryLow && z.entryHigh === reached[0]!.entryHigh);
    const which = reached.map(word).join(" and ");
    const where = sameZone
      ? `inside the entry zone of ${range(reached[0]!)}`
      : `inside the ${reached.map((z) => `${word(z)} entry zone of ${range(z)}`).join(" and the ")}`;
    const one = reached.length === 1 ? reached[0]! : null;
    const plan = one && (positive(one.stop) || positive(one.target1))
      ? ` Its plan: stop ${positive(one.stop) ? formatInr(one.stop) : "not set"}, first target ${positive(one.target1) ? formatInr(one.target1) : "not set"}.`
      : "";
    const from = [...new Set(reached.map((z) => z.date))].sort().map(shortDate).join(" and ");
    const lists = listsOf.get(symbol) ?? [];
    push("ENTRY", symbol, "WATCHLIST", 1, `ENTRY:${symbol}`, `${symbol} reached the entry zone of its ${which} buy call${reached.length > 1 ? "s" : ""}`,
      `${priceAt(p)}, ${where}.${plan} The call is from the close of ${from} and can change at the next close.`,
      { ...base(p), zones: reached.map((z) => ({ horizon: z.horizon, recommendation: z.recommendation, date: z.date, entryLow: z.entryLow, entryHigh: z.entryHigh, stop: z.stop, target1: z.target1 })), ...(lists.length ? { lists } : {}) });
  }

  events.sort(compareAlerts);
  return { events, checked: [...prices.keys()], notChecked };
}
