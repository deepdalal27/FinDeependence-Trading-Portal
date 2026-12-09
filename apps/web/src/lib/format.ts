/**
 * Display helpers shared by server and client components. Times are shown in IST, the market's time zone; numbers
 * use Indian digit grouping. A missing value is shown as an em dash, never as zero.
 */
import { formatCrore, formatInr, formatNumber, formatPct } from "@fd/core";
import type { Horizon, Recommendation } from "@fd/quant";

export { formatCrore, formatInr, formatNumber, formatPct };

export const NA = "—";

const IST = "Asia/Kolkata";

/** "7 Dec 2026" from "2026-12-07" (a calendar date, no time zone involved). */
export function formatDate(iso: string | null | undefined, opts: { weekday?: boolean; year?: boolean } = {}): string {
  if (!iso) return NA;
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return NA;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    ...(opts.year === false ? {} : { year: "numeric" }),
    ...(opts.weekday ? { weekday: "short" } : {}),
  }).format(d);
}

/** "07:06 IST" (and the date when it is not `sameDayAs`). */
export function formatIstTime(instant: string | Date | null | undefined, withDate = false): string {
  if (!instant) return NA;
  const d = typeof instant === "string" ? new Date(instant) : instant;
  if (Number.isNaN(d.getTime())) return NA;
  const time = new Intl.DateTimeFormat("en-IN", { timeZone: IST, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  if (!withDate) return `${time} IST`;
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "numeric", month: "short" }).format(d);
  return `${day}, ${time} IST`;
}

/** Calendar days from an ISO date to today in IST. */
export function daysSince(iso: string, now: Date = new Date()): number {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: IST }).format(now);
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}

/** A price: ₹1,234.50; large index levels keep two decimals as NSE publishes them. */
export const price = (v: number | null | undefined) => formatInr(v, 2);
export const level = (v: number | null | undefined) => formatNumber(v, 2);
export const pct = (v: number | null | undefined, decimals = 2) => formatPct(v, decimals);
export const int = (v: number | null | undefined) => formatNumber(v, 0);
export const score = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? NA : Math.round(v).toString());
export const ratio = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? NA : `${v.toFixed(2)}R`);

export const REC_LABEL: Record<Recommendation, string> = {
  STRONG_BUY: "Strong buy",
  BUY: "Buy",
  HOLD: "Hold",
  REDUCE: "Reduce",
  SELL: "Sell",
  AVOID: "Avoid",
  INSUFFICIENT_DATA: "Insufficient data",
};

export type Tone = "up" | "down" | "hold" | "warn" | "muted";

export const REC_TONE: Record<Recommendation, Tone> = {
  STRONG_BUY: "up",
  BUY: "up",
  HOLD: "hold",
  REDUCE: "down",
  SELL: "down",
  AVOID: "warn",
  INSUFFICIENT_DATA: "muted",
};

export const HORIZON_LABEL: Record<Horizon, string> = { SWING: "Swing", POSITIONAL: "Positional", INVESTMENT: "Investment" };
export const HORIZON_SPAN: Record<Horizon, string> = { SWING: "2–15 sessions", POSITIONAL: "2–12 weeks", INVESTMENT: "6–24 months" };

export const CAP_LABEL: Record<string, string> = { LARGE: "Large cap", MID: "Mid cap", SMALL: "Small cap", MICRO: "Micro cap", UNKNOWN: "Size unknown" };

/** The market regime in plain words (the technical name is REGIME_TECH: an uptrend is a bullish regime). */
export const REGIME_LABEL: Record<string, string> = { BULLISH: "Uptrend", BEARISH: "Downtrend", SIDEWAYS: "Sideways", INSUFFICIENT_DATA: "Not enough data" };
export const REGIME_TECH: Record<string, string> = { BULLISH: "bullish", BEARISH: "bearish", SIDEWAYS: "sideways", INSUFFICIENT_DATA: "unknown" };
/** What the regime means for the calls, in a sentence (the caps applied in packages/quant/src/signals/signal.ts). */
export const REGIME_MEANS: Record<string, string> = {
  BULLISH: "Most of the evidence points up. Buy and strong buy calls are both allowed.",
  SIDEWAYS: "No clear direction. Buy calls are allowed, but strong buys wait for an uptrend.",
  BEARISH: "Most of the evidence points down. The rules give no buy calls until it turns: one stock's strength is not enough against the market.",
  INSUFFICIENT_DATA: "There is not enough index history to judge the market. Buy calls are capped at buy.",
};
export const REGIME_TONE: Record<string, Tone> = { BULLISH: "up", BEARISH: "down", SIDEWAYS: "hold", INSUFFICIENT_DATA: "muted" };

export const QUADRANT_LABEL: Record<string, string> = { LEADING: "Leading", WEAKENING: "Weakening", LAGGING: "Lagging", IMPROVING: "Improving" };
export const QUADRANT_TONE: Record<string, Tone> = { LEADING: "up", WEAKENING: "warn", LAGGING: "down", IMPROVING: "hold" };

export const FILTER_LABEL: Record<string, string> = {
  LIQUIDITY: "Too thinly traded",
  EXTREME_VOLATILITY: "Extreme volatility",
  TRADE_FOR_TRADE: "Trade-for-trade segment",
  ADVERSE_EVENTS: "Adverse event",
  CRITICAL_RED_FLAG: "Critical financial red flag",
  STALE_DATA: "No close on the latest session",
};

export const TONE_TEXT: Record<Tone, string> = {
  up: "text-up",
  down: "text-down",
  hold: "text-hold",
  warn: "text-warn",
  muted: "text-ink-3",
};

/** Sign of a change as text, so direction never rests on colour alone. */
export const toneOf = (v: number | null | undefined): Tone => (v == null || v === 0 || !Number.isFinite(v) ? "muted" : v > 0 ? "up" : "down");
