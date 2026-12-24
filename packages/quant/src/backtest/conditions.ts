/**
 * Would a market-wide condition (a macro reading) have improved the calls? Splits a backtest's closed trades by whether
 * the condition stood when each signal was made, and compares their net returns, on an early period and a later one.
 *
 * Trades of the same weeks rise and fall together, so they are not independent evidence: the interval resamples whole
 * calendar blocks (months or quarters), not trades. A rule counts as supported only when skipping the trades made under
 * the condition helped in the early period and, separately, in the later one. With few blocks the interval is a little
 * too narrow (on pure noise one period's excludes zero 3 to 6 times in 100 instead of 2.5), which is one more reason
 * to ask for both periods: together they did so in none of 300 trials.
 */
import { mulberry32 } from "./random.js";

export interface MacroReading {
  date: string;
  value: number;
}
export type MacroSeries = Readonly<Record<string, readonly MacroReading[]>>;

/** The latest reading usable on `date`: dated at least `lagDays` days before it, so nothing published later is used. */
export function readingAsOf(series: readonly MacroReading[] | undefined, date: string, lagDays: number): MacroReading | null {
  if (!series) return null;
  const limit = shiftDays(date, -lagDays);
  let lo = 0;
  let hi = series.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid]!.date <= limit) lo = mid + 1;
    else hi = mid;
  }
  return lo ? series[lo - 1]! : null;
}

function shiftDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export interface MacroCondition {
  key: string;
  label: string;
  /** True when the condition stands on the day, false when it does not, null when it cannot be known. */
  holds(series: MacroSeries, date: string): boolean | null;
}

/** The change over about a month (30 days) between two readings, both usable on the day. */
function monthChange(series: MacroSeries, name: string, date: string, lagDays: number, kind: "pct" | "points"): number | null {
  const now = readingAsOf(series[name], date, lagDays);
  const before = readingAsOf(series[name], date, lagDays + 30);
  // readings that stop long before the day say nothing about it
  if (!now || !before || now.date < shiftDays(date, -(lagDays + 14))) return null;
  return kind === "pct" ? (now.value / before.value - 1) * 100 : now.value - before.value;
}

const above = (x: number | null, limit: number) => (x == null ? null : x > limit);
// The US and euro readings of a day come out after India's close; Brent is published about a week late.
const rupee: MacroCondition["holds"] = (s, d) => above(monthChange(s, "USDINR", d, 1, "pct"), 1);
const yields: MacroCondition["holds"] = (s, d) => above(monthChange(s, "US_10Y", d, 1, "points"), 0.25);
const oil: MacroCondition["holds"] = (s, d) => above(monthChange(s, "BRENT_USD", d, 8, "pct"), 10);

/** The conditions tested, all of them fixed before any result was seen; every one is reported. */
export const MACRO_CONDITIONS: readonly MacroCondition[] = [
  { key: "rupeeFalling", label: "Rupee down more than 1% against the dollar in a month", holds: rupee },
  { key: "yieldsRising", label: "US 10-year yield up more than 0.25 points in a month", holds: yields },
  { key: "oilRising", label: "Brent crude up more than 10% in a month", holds: oil },
  {
    key: "twoOfThree",
    label: "At least two of the three above",
    holds: (s, d) => {
      const all = [rupee(s, d), yields(s, d), oil(s, d)];
      return all.some((x) => x == null) ? null : all.filter(Boolean).length >= 2;
    },
  },
  {
    key: "ratesRising",
    label: "The RBI's last repo-rate change was a rise",
    holds: (s, d) => {
      const now = readingAsOf(s.INDIA_REPO_RATE, d, 1);
      if (!now || now.date < shiftDays(d, -21)) return null;
      const earlier = (s.INDIA_REPO_RATE ?? []).filter((r) => r.date <= now.date && r.value !== now.value).at(-1);
      return earlier ? now.value > earlier.value : null;
    },
  },
  {
    // a month's figure comes out around the middle of the next one
    key: "inflationHigh",
    label: "Consumer inflation above 6%",
    holds: (s, d) => {
      const cpi = readingAsOf(s.INDIA_CPI_YOY, d, 20);
      return !cpi || cpi.date < shiftDays(d, -75) ? null : cpi.value > 6;
    },
  },
];

export interface ConditionTrade {
  signalDate: string;
  netReturnPct: number;
}

export interface ConditionPeriod {
  from: string;
  to: string;
  /** Trades made while the condition stood, and while it did not. */
  under: number;
  otherwise: number;
  underMeanPct: number | null;
  otherwiseMeanPct: number | null;
  /** Mean net return of the other trades less that of the trades under the condition: above 0, skipping helped. */
  gainPct: number | null;
  /** 95% interval of the gain from resampling calendar blocks; null with too few blocks on either side. */
  lowPct: number | null;
  highPct: number | null;
}

export interface ConditionResult {
  key: string;
  label: string;
  /** Trades whose condition could not be known. */
  unknown: number;
  early: ConditionPeriod;
  late: ConditionPeriod;
  /** Skipping helped in both periods, each with an interval above zero. */
  supported: boolean;
}

export interface ConditionOptions {
  /** Share of the calendar span that is the early period. */
  earlyShare: number;
  /** Months in a resampled block: at least as long as a trade is held. */
  blockMonths: number;
  resamples: number;
  seed: number;
}
export const DEFAULT_CONDITION_OPTIONS: ConditionOptions = { earlyShare: 0.6, blockMonths: 1, resamples: 2000, seed: 1 };

/** Blocks each side needs before an interval is given. */
const MIN_BLOCKS = 4;

export function testConditions(
  trades: readonly ConditionTrade[],
  series: MacroSeries,
  conditions: readonly MacroCondition[] = MACRO_CONDITIONS,
  opts: Partial<ConditionOptions> = {},
): { split: string; results: ConditionResult[] } | null {
  const o = { ...DEFAULT_CONDITION_OPTIONS, ...opts };
  if (!trades.length) return null;
  const dates = trades.map((t) => t.signalDate).sort();
  const first = Date.parse(`${dates[0]}T00:00:00Z`);
  const last = Date.parse(`${dates.at(-1)}T00:00:00Z`);
  const split = new Date(first + (last - first) * o.earlyShare).toISOString().slice(0, 10);
  const results = conditions.map((c) => {
    const byDate = new Map([...new Set(dates)].map((d) => [d, c.holds(series, d)]));
    const known = trades.flatMap((t) => {
      const under = byDate.get(t.signalDate);
      return under == null ? [] : [{ ...t, under }];
    });
    const early = period(known.filter((t) => t.signalDate <= split), dates[0]!, split, o);
    const late = period(known.filter((t) => t.signalDate > split), split, dates.at(-1)!, o);
    return {
      key: c.key, label: c.label, unknown: trades.length - known.length, early, late,
      supported: early.lowPct != null && late.lowPct != null && early.lowPct > 0 && late.lowPct > 0,
    };
  });
  return { split, results };
}

function period(trades: ReadonlyArray<ConditionTrade & { under: boolean }>, from: string, to: string, o: ConditionOptions): ConditionPeriod {
  // per block: count and sum of returns, under the condition and otherwise
  const blocks = new Map<number, [n1: number, s1: number, n0: number, s0: number]>();
  for (const t of trades) {
    const id = Math.floor((Number(t.signalDate.slice(0, 4)) * 12 + Number(t.signalDate.slice(5, 7)) - 1) / o.blockMonths);
    const b = blocks.get(id) ?? [0, 0, 0, 0];
    const k = t.under ? 0 : 2;
    b[k]! += 1;
    b[k + 1]! += t.netReturnPct;
    blocks.set(id, b);
  }
  const all = [...blocks.values()];
  const total = (pick: ReadonlyArray<readonly number[]>) => pick.reduce<number[]>((a, b) => a.map((x, i) => x + b[i]!), [0, 0, 0, 0]);
  const gain = (t: readonly number[]) => (t[0] && t[2] ? t[3]! / t[2]! - t[1]! / t[0]! : null);
  const sum = total(all);
  let low: number | null = null;
  let high: number | null = null;
  if (all.filter((b) => b[0]).length >= MIN_BLOCKS && all.filter((b) => b[2]).length >= MIN_BLOCKS) {
    const rand = mulberry32(o.seed);
    const gains: number[] = [];
    for (let i = 0; i < o.resamples; i++) {
      const g = gain(total(all.map(() => all[Math.floor(rand() * all.length)]!)));
      if (g != null) gains.push(g);
    }
    gains.sort((a, b) => a - b);
    low = gains[Math.floor(gains.length * 0.025)]!;
    high = gains[Math.min(gains.length - 1, Math.floor(gains.length * 0.975))]!;
  }
  return {
    from, to, under: sum[0]!, otherwise: sum[2]!,
    underMeanPct: sum[0] ? sum[1]! / sum[0]! : null, otherwiseMeanPct: sum[2] ? sum[3]! / sum[2]! : null,
    gainPct: gain(sum), lowPct: low, highPct: high,
  };
}
