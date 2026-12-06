/**
 * Equal-weight composites: an index-like series for a group of stocks (an NSE sector, or the whole classified
 * universe), built from the members' own daily returns. Each session's return is the plain average of the
 * returns of members that closed on that session AND on the previous session of the calendar, so a stock
 * that skipped sessions never contributes a multi-day move as one day. The level starts at 100.
 *
 * These are computed here, not published by NSE, and use today's membership for the whole history (a stock that
 * left the group earlier is not in it): fine for current strength, biased for backtests. Labelled as such.
 */
export interface CompositePoint {
  date: string;
  close: number;
  /** Members whose return counted on this session. */
  members: number;
}

export class EqualWeightComposites {
  private readonly index = new Map<string, number>();
  private readonly sums = new Map<string, Float64Array>();
  private readonly counts = new Map<string, Int32Array>();
  private readonly stocks = new Map<string, number>();

  /** `calendar`: the sessions, ascending (normally the benchmark index's dates). */
  constructor(private readonly calendar: readonly string[]) {
    calendar.forEach((d, i) => {
      if (i > 0 && calendar[i - 1]! >= d) throw new RangeError("calendar must be strictly ascending");
      this.index.set(d, i);
    });
  }

  /** Adds one stock's closes (ascending dates) to each of its groups. Dates outside the calendar are ignored. */
  add(groups: readonly string[], bars: ReadonlyArray<{ date: string; close: number }>): void {
    if (!groups.length) return;
    const n = this.calendar.length;
    const targets = groups.map((g) => {
      if (!this.sums.has(g)) {
        this.sums.set(g, new Float64Array(n));
        this.counts.set(g, new Int32Array(n));
      }
      this.stocks.set(g, (this.stocks.get(g) ?? 0) + 1);
      return [this.sums.get(g)!, this.counts.get(g)!] as const;
    });
    let prevIdx = -2;
    let prevClose = NaN;
    let prevDate = "";
    for (const b of bars) {
      if (b.date <= prevDate) throw new RangeError("bars must be in ascending date order");
      prevDate = b.date;
      const i = this.index.get(b.date);
      if (i == null) continue;
      if (i === prevIdx + 1 && prevClose > 0 && b.close > 0) {
        const r = b.close / prevClose - 1;
        for (const [s, c] of targets) {
          s[i] = s[i]! + r;
          c[i] = c[i]! + 1;
        }
      }
      prevIdx = i;
      prevClose = b.close;
    }
  }

  get groups(): string[] {
    return [...this.sums.keys()].sort();
  }

  /** Stocks added to a group. */
  size(group: string): number {
    return this.stocks.get(group) ?? 0;
  }

  /**
   * The group's composite: no value on sessions where fewer than `minMembers` returns counted (its level then
   * carries over to the next session that has enough). Starts at the first session with enough members.
   */
  series(group: string, minMembers = 3): CompositePoint[] {
    const s = this.sums.get(group);
    const c = this.counts.get(group);
    if (!s || !c) return [];
    const out: CompositePoint[] = [];
    let level = 100;
    let started = false;
    for (let i = 0; i < this.calendar.length; i++) {
      if (c[i]! < minMembers) continue;
      if (started) level *= 1 + s[i]! / c[i]!;
      else started = true;
      out.push({ date: this.calendar[i]!, close: level, members: c[i]! });
    }
    return out;
  }
}
