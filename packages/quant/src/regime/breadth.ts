/**
 * Market breadth from many stocks' daily closes: how many advanced, how many closed above their own 50- and
 * 200-session averages, and how many made 52-week closing highs or lows. Each stock counts on the dates it
 * traded, from its own history up to that date (no look-ahead).
 *
 * Closes must be split- and bonus-adjusted, or a split reads as a crash. Stocks are added one at a time, so a
 * whole exchange can be aggregated without holding every series in memory.
 */
import { isNum, lag, rollingMax, rollingMin, sma } from "../series.js";

export interface BreadthBar {
  date: string;
  close: number;
}

export interface BreadthPoint {
  date: string;
  /** Stocks with a close on this date and an earlier one to compare with. */
  traded: number;
  advances: number;
  declines: number;
  unchanged: number;
  /** Stocks with 50 sessions of history on this date, and how many of them closed above their 50-session average. */
  with50: number;
  above50: number;
  with200: number;
  above200: number;
  /** Stocks with 252 sessions of history: a close above (below) every close of the 251 sessions before it. */
  with252: number;
  newHighs: number;
  newLows: number;
}

const empty = (date: string): BreadthPoint => ({
  date, traded: 0, advances: 0, declines: 0, unchanged: 0, with50: 0, above50: 0, with200: 0, above200: 0, with252: 0, newHighs: 0, newLows: 0,
});

export class BreadthAccumulator {
  private readonly byDate = new Map<string, BreadthPoint>();
  private stocks = 0;

  /** Adds one stock's closes (sorted by date, one series). */
  add(bars: readonly BreadthBar[]): void {
    for (let i = 1; i < bars.length; i++) {
      if (!(bars[i]!.date > bars[i - 1]!.date)) throw new RangeError(`bars must be sorted by date without duplicates (at ${bars[i]!.date})`);
    }
    const c = bars.map((b) => b.close);
    const s50 = sma(c, 50);
    const s200 = sma(c, 200);
    const prior = lag(c, 1);
    const priorMax = rollingMax(prior, 251);
    const priorMin = rollingMin(prior, 251);
    for (let i = 0; i < bars.length; i++) {
      const date = bars[i]!.date;
      let p = this.byDate.get(date);
      if (!p) this.byDate.set(date, (p = empty(date)));
      const close = c[i]!;
      const prev = prior[i];
      if (isNum(prev)) {
        p.traded++;
        if (close > prev) p.advances++;
        else if (close < prev) p.declines++;
        else p.unchanged++;
      }
      const a50 = s50[i];
      if (isNum(a50)) {
        p.with50++;
        if (close > a50) p.above50++;
      }
      const a200 = s200[i];
      if (isNum(a200)) {
        p.with200++;
        if (close > a200) p.above200++;
      }
      const hi = priorMax[i];
      const lo = priorMin[i];
      if (isNum(hi) && isNum(lo)) {
        p.with252++;
        if (close > hi) p.newHighs++;
        if (close < lo) p.newLows++;
      }
    }
    this.stocks++;
  }

  get stockCount(): number {
    return this.stocks;
  }

  /** One point per date any stock traded, oldest first. */
  points(): BreadthPoint[] {
    return [...this.byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
}

export function breadthFromCloses(stocks: Iterable<readonly BreadthBar[]>): BreadthPoint[] {
  const acc = new BreadthAccumulator();
  for (const s of stocks) acc.add(s);
  return acc.points();
}
