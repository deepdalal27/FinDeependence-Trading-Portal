/**
 * Live prices: NSE's official cm-market feed, delayed 1–3 minutes and refreshed about once a minute, never tick data.
 * The server reads it at view time (`lib/server/live.ts`) and the browser asks for it through `/api/live`. These are
 * the shapes both sides share, and the pure rules for showing them.
 */
import { MARKET_OPEN_MIN, classifyFreshness, istClock, istDate, isWithinRegularSessionHours, type IsoDate } from "@fd/core";

export interface LivePrice {
  symbol: string;
  last: number;
  /** Against NSE's previous close (which NSE adjusts on an ex-date), as the feed publishes it. */
  change: number | null;
  pctChange: number | null;
  prevClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  /** The exchange's time of the value (ISO), or null when the feed gave none. */
  at: string | null;
}

export interface LiveIndex {
  /** The board's name for it, e.g. "Nifty 50". */
  name: string;
  last: number;
  change: number | null;
  pctChange: number | null;
  prevClose: number | null;
  at: string | null;
}

export interface LiveSnapshot {
  /** When the server read the feed (ISO). */
  retrievedAt: string;
  quotes: Record<string, LivePrice>;
  /** Symbols asked for that the feed did not price: no trade yet today, suspended, or not in the feed. */
  unpriced: string[];
  indices: LiveIndex[];
  /** Set when the feed could not be reached: the pages then keep showing the last close. */
  error: string | null;
}

/** NSE symbols: letters, digits and & _ . - (M&M, BAJAJ-AUTO). */
export const LIVE_SYMBOL = /^[A-Z0-9][A-Z0-9&_.-]{0,19}$/;
/** At most this many stocks in one request: a page asks for what it shows, and each stock is one feed call. */
export const MAX_LIVE_SYMBOLS = 40;
/** How often an open page asks again during the session: the feed itself refreshes once a minute. */
export const LIVE_POLL_MS = 60_000;

/** The index board's stored names and the feed's names for them. */
export const LIVE_INDEX_NAMES: Readonly<Record<string, string>> = Object.freeze({
  "Nifty 50": "NIFTY 50",
  "Nifty Bank": "NIFTY BANK",
  "Nifty Next 50": "NIFTY NEXT 50",
  "Nifty Midcap 150": "NIFTY MIDCAP 150",
  "Nifty Smallcap 250": "NIFTY SMLCAP 250",
  "Nifty 100": "NIFTY 100",
  "Nifty 500": "NIFTY 500",
  "Nifty Midcap 100": "NIFTY MIDCAP 100",
  "Nifty Smallcap 100": "NIFTY SMLCAP 100",
  "Nifty Financial Services": "NIFTY FIN SERVICE",
  "India VIX": "INDIA VIX",
});

export type LiveQuery = { symbols: string[]; indices: string[] };

/** Reads `?symbols=A,B&indices=Nifty 50,India VIX`: known index names only, valid symbols only, each once. */
export function parseLiveQuery(params: URLSearchParams): LiveQuery | { error: string } {
  const list = (k: string) =>
    (params.get(k) ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const symbols = [...new Set(list("symbols").map((s) => s.toUpperCase()))];
  const bad = symbols.find((s) => !LIVE_SYMBOL.test(s));
  if (bad) return { error: "A symbol is not an NSE symbol." };
  if (symbols.length > MAX_LIVE_SYMBOLS) return { error: `Ask for at most ${MAX_LIVE_SYMBOLS} stocks at a time.` };
  const indices = [...new Set(list("indices"))];
  if (indices.some((n) => !(n in LIVE_INDEX_NAMES))) return { error: "An index is not on the board." };
  if (!symbols.length && !indices.length) return { error: "Ask for at least one stock or index." };
  return { symbols: symbols.sort(), indices };
}

/** The request's query string, in a stable order so that identical requests look identical. */
export function liveQueryString(symbols: readonly string[], indices: readonly string[] = []): string {
  const p = new URLSearchParams();
  const s = [...new Set(symbols.map((x) => x.toUpperCase()))].sort();
  if (s.length) p.set("symbols", s.join(","));
  if (indices.length) p.set("indices", [...new Set(indices)].join(","));
  return p.toString();
}

/**
 * Whether a live value says something the stored closes do not: it is from a later IST date than the latest stored
 * session. In the evening, after the day's closes are loaded, the feed only repeats them, so the pages show the
 * close alone.
 */
export function isNewerThanSession(at: string | null | undefined, session: IsoDate | null | undefined): boolean {
  if (!at) return false;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return false;
  return session == null || istDate(d) > session;
}

export type LiveTone = "live" | "lagging" | "closed" | "unknown";

const istTime = (d: Date) =>
  d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * How old a live value is, in words. During the session: "12:28 IST, delayed about 2 min" (within the feed's usual
 * delay) or "12:10 IST, 18 min behind" (the feed lags). After it: the time of the day's last price, which is not the
 * official close (that comes with the evening load), or the date of an older value.
 */
export function liveFreshness(at: string | null | undefined, now: Date = new Date()): { tone: LiveTone; text: string } {
  const ts = at ? new Date(at) : null;
  if (!ts || Number.isNaN(ts.getTime())) return { tone: "unknown", text: "time not given by the feed" };
  const f = classifyFreshness(ts, now, now);
  const time = `${istTime(ts)} IST`;
  if (f.status === "DELAYED_LIVE") return { tone: "live", text: `${time}, delayed about ${Math.max(1, Math.round(f.ageMinutes ?? 1))} min` };
  if (f.status === "LAGGING") return { tone: "lagging", text: `${time}, ${Math.round(f.ageMinutes ?? 0)} min behind` };
  if (istDate(ts) === istDate(now)) return { tone: "closed", text: `${time}, the day's last price; the official close comes with the evening load` };
  return { tone: "closed", text: `${time} on ${ts.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })}` };
}

/** Milliseconds until a minute after the next weekday open (09:15 IST), when the feed has the session's first values. */
export function msUntilNextSession(now: Date): number {
  const { minutes, weekday } = istClock(now);
  const open = MARKET_OPEN_MIN + 1;
  const intoMinute = now.getUTCSeconds() * 1000 + now.getUTCMilliseconds();
  for (let d = 0; d < 8; d++) {
    const wd = (weekday + d) % 7;
    if (wd === 0 || wd === 6 || (d === 0 && minutes >= open)) continue;
    return Math.max(LIVE_POLL_MS, (d * 1440 + open - minutes) * 60_000 - intoMinute);
  }
  return 24 * 60 * 60_000;
}

/**
 * How long an open page waits before asking again: a minute during the session (weekdays 09:15–15:30 IST), and
 * outside it until the next open, so a page left open overnight asks nothing. Exchange holidays are not known here:
 * when half an hour after the open every value is still from an earlier day, the day is taken as a holiday and the
 * page waits for the next open.
 */
export function pollDelay(now: Date, snapshot: LiveSnapshot | null): number {
  if (!isWithinRegularSessionHours(now)) return msUntilNextSession(now);
  if (snapshot && istClock(now).minutes >= MARKET_OPEN_MIN + 30) {
    const stamps = [...Object.values(snapshot.quotes).map((q) => q.at), ...snapshot.indices.map((i) => i.at)].filter((t): t is string => t != null);
    const today = istDate(now);
    if (stamps.length && stamps.every((t) => istDate(new Date(t)) < today)) return msUntilNextSession(now);
  }
  return LIVE_POLL_MS;
}

export interface PlanLevels {
  stop: number | null;
  entryLow: number | null;
  entryHigh: number | null;
  target1: number | null;
  target2: number | null;
}

export type PlanPlace = "STOP" | "BELOW_ENTRY" | "IN_ENTRY" | "ABOVE_ENTRY" | "TARGET1" | "TARGET2" | "BETWEEN";

/** Percent from `base` to `value`, rounded to one decimal, without a sign. */
const gap = (value: number, base: number) => `${Math.abs(((value - base) / base) * 100).toFixed(1)}%`;

/**
 * Where a price sits in a trade plan, in words: at or below the stop, below, in or above the entry zone, or past a
 * target. Levels missing from the plan are skipped; a plan for a holding has no entry zone.
 */
export function placeInPlan(price: number, plan: PlanLevels): { place: PlanPlace; text: string; tone: "up" | "down" | "hold" } {
  const { stop, entryLow, entryHigh, target1, target2 } = plan;
  if (stop != null && price <= stop) return { place: "STOP", text: "at or below the stop", tone: "down" };
  if (target2 != null && price >= target2) return { place: "TARGET2", text: "past target 2", tone: "up" };
  if (target1 != null && price >= target1) return { place: "TARGET1", text: "past target 1", tone: "up" };
  const lo = entryLow ?? entryHigh;
  const hi = entryHigh ?? entryLow;
  if (lo != null && hi != null) {
    if (price < Math.min(lo, hi)) return { place: "BELOW_ENTRY", text: `${gap(price, Math.min(lo, hi))} below the entry zone`, tone: "hold" };
    if (price <= Math.max(lo, hi)) return { place: "IN_ENTRY", text: "in the entry zone", tone: "up" };
    return { place: "ABOVE_ENTRY", text: `${gap(price, Math.max(lo, hi))} above the entry zone`, tone: "hold" };
  }
  return { place: "BETWEEN", text: "between the stop and the targets", tone: "hold" };
}
