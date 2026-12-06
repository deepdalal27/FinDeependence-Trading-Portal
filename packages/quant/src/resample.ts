import type { PriceBar } from "./engine.js";

export interface ResampledBar extends PriceBar {
  /** First session date in the period; `date` is the last, so the bar is known only once that session closes. */
  periodStart: string;
  sessions: number;
  /** The period may still have sessions to come (the last bar of a series whose period has not ended). */
  partial: boolean;
}

const dayOfWeek = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay(); // 0 Sunday … 6 Saturday

/** Monday of the ISO week containing `d`. */
function weekKey(d: string): string {
  const t = Date.parse(`${d}T00:00:00Z`);
  const back = (dayOfWeek(d) + 6) % 7;
  return new Date(t - back * 86_400_000).toISOString().slice(0, 10);
}

const monthKey = (d: string) => d.slice(0, 7);

/** Whether a weekday after `d` remains in the same week or month (holidays aside: those are not known here). */
function weekdaysRemain(d: string, period: "week" | "month"): boolean {
  if (period === "week") return dayOfWeek(d) < 5;
  const t = Date.parse(`${d}T00:00:00Z`);
  for (let k = 1; k <= 7; k++) {
    const next = new Date(t + k * 86_400_000).toISOString().slice(0, 10);
    if (monthKey(next) !== monthKey(d)) return false;
    const w = dayOfWeek(next);
    if (w >= 1 && w <= 5) return true;
  }
  return false;
}

const sumOrNull = (xs: Array<number | null | undefined>) => (xs.every((x) => x != null) ? xs.reduce<number>((s, x) => s + x!, 0) : null);

/**
 * Daily bars to weekly (ISO weeks, Monday to Friday) or monthly bars: first open, highest high, lowest low,
 * last close, summed volume; traded value and delivery are summed only if every session has them. A weekly bar
 * is dated by its last session, so an indicator on weekly bars stays free of look-ahead when joined to daily
 * dates. The last bar is marked partial when its week or month can still have sessions.
 */
export function resample(bars: readonly PriceBar[], period: "week" | "month"): ResampledBar[] {
  const key = period === "week" ? weekKey : monthKey;
  const out: ResampledBar[] = [];
  let group: PriceBar[] = [];
  const flush = () => {
    if (group.length === 0) return;
    const first = group[0]!;
    const last = group[group.length - 1]!;
    out.push({
      date: last.date,
      periodStart: first.date,
      open: first.open,
      high: Math.max(...group.map((b) => b.high)),
      low: Math.min(...group.map((b) => b.low)),
      close: last.close,
      volume: group.reduce((s, b) => s + b.volume, 0),
      tradedValue: sumOrNull(group.map((b) => b.tradedValue)),
      deliveryQty: sumOrNull(group.map((b) => b.deliveryQty)),
      sessions: group.length,
      partial: false,
    });
    group = [];
  };
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    if (i > 0 && !(b.date > bars[i - 1]!.date)) throw new RangeError(`bars must be sorted by date without duplicates (at ${b.date})`);
    if (group.length > 0 && key(b.date) !== key(group[0]!.date)) flush();
    group.push(b);
  }
  flush();
  const last = out[out.length - 1];
  if (last) last.partial = weekdaysRemain(last.date, period);
  return out;
}
