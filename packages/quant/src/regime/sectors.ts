/**
 * Sector strength: how each sector index has done against the benchmark, whether its relative strength is
 * rising or fading, and where it ranks. The rotation view (leading, weakening, lagging, improving) follows the
 * idea of a relative rotation graph but uses only the formulas stated here.
 *
 * Point in time: only sessions up to `asOf` are used. Sector indices with a short history (several NSE sector
 * indices start in 2025–2026 in the source) simply have fewer measures.
 */
import { alignByDate } from "../align.js";
import { isNum, sma } from "../series.js";

export interface SectorSeries {
  name: string;
  bars: ReadonlyArray<{ date: string; close: number }>;
}

export type RotationQuadrant = "LEADING" | "WEAKENING" | "LAGGING" | "IMPROVING";
export const RETURN_WINDOWS = { "1W": 5, "1M": 21, "3M": 63, "6M": 126, "1Y": 252 } as const;
export type ReturnWindow = keyof typeof RETURN_WINDOWS;

export interface SectorStrength {
  name: string;
  date: string | null;
  close: number | null;
  /** Price return over each window, percent. */
  returns: Record<ReturnWindow, number | null>;
  /** Sector return minus benchmark return over the same sessions, percentage points. */
  relative: Record<ReturnWindow, number | null>;
  /** 100 × (sector ÷ benchmark) ÷ its 50-session average: above 100, the sector is ahead of its recent relative trend. */
  rsTrend: number | null;
  /** 100 × rsTrend ÷ rsTrend 10 sessions earlier: above 100, relative strength is improving. */
  rsMomentum: number | null;
  quadrant: RotationQuadrant | null;
  trend: { aboveSma50: boolean | null; aboveSma200: boolean | null; sma50AboveSma200: boolean | null };
  /** 0–100: mean percentile, among sectors, of relative return over 1M, 3M and 6M (those available). */
  score: number | null;
  /** 1 is the strongest by score. */
  rank: number | null;
  /** Why the sector is left out of the ranking (null when it is ranked). */
  excluded: string | null;
}

export interface SectorReport {
  asOf: string | null;
  benchmark: string;
  sectors: SectorStrength[];
  /** Top and bottom quarter of ranked sectors. */
  leading: string[];
  lagging: string[];
  notes: string[];
}

export const DEFAULT_SECTOR_OPTIONS = {
  rsAverage: 50,
  rsMomentumLookback: 10,
  /** Sectors needed with a window's return before that window counts in the score. */
  minSectorsPerWindow: 5,
  scoreWindows: ["1M", "3M", "6M"] as ReturnWindow[],
};

/** Differences from 100 smaller than this are rounding, not a signal. */
const LEVEL_TOLERANCE = 1e-9;
const side = (x: number) => (x > 100 + LEVEL_TOLERANCE ? 1 : x < 100 - LEVEL_TOLERANCE ? -1 : 0);

/**
 * Improving or weakening needs relative strength that is actually changing. With momentum unchanged the sector
 * keeps its side of the trend: steadily ahead is LEADING, steadily behind (or exactly level) is LAGGING. A sector on
 * the trend line whose momentum moves is crossing it: IMPROVING going up, WEAKENING going down.
 */
export function quadrantOf(rsTrend: number, rsMomentum: number): RotationQuadrant {
  const ahead = side(rsTrend);
  const rising = side(rsMomentum);
  if (rising > 0) return ahead > 0 ? "LEADING" : "IMPROVING";
  if (rising < 0) return ahead < 0 ? "LAGGING" : "WEAKENING";
  return ahead > 0 ? "LEADING" : "LAGGING";
}

const nullWindows = (): Record<ReturnWindow, number | null> => ({ "1W": null, "1M": null, "3M": null, "6M": null, "1Y": null });

/** Percentile (0 lowest … 100 highest) of each value among the values, ties sharing their average rank. */
function percentiles(values: number[]): number[] {
  const n = values.length;
  if (n === 1) return [50];
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(n);
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && order[j + 1]![0] === order[i]![0]) j++;
    const avgRank = (i + j) / 2;
    for (let k = i; k <= j; k++) out[order[k]![1]] = (100 * avgRank) / (n - 1);
    i = j + 1;
  }
  return out;
}

export function sectorStrength(
  sectors: readonly SectorSeries[],
  benchmark: { name: string; bars: ReadonlyArray<{ date: string; close: number }> },
  opts: { asOf?: string | null } & Partial<typeof DEFAULT_SECTOR_OPTIONS> = {},
): SectorReport {
  const o = { ...DEFAULT_SECTOR_OPTIONS, ...opts };
  const cut = <T extends { date: string }>(bars: readonly T[]) => (opts.asOf ? bars.filter((b) => b.date <= opts.asOf!) : bars);
  const bench = cut(benchmark.bars);
  const asOf = bench.at(-1)?.date ?? null;
  const notes: string[] = [];
  if (!asOf) notes.push("no benchmark sessions on or before the date");

  const rows: SectorStrength[] = sectors.map((s) => {
    const bars = cut(s.bars);
    const base: SectorStrength = {
      name: s.name, date: bars.at(-1)?.date ?? null, close: bars.at(-1)?.close ?? null, returns: nullWindows(), relative: nullWindows(),
      rsTrend: null, rsMomentum: null, quadrant: null, trend: { aboveSma50: null, aboveSma200: null, sma50AboveSma200: null },
      score: null, rank: null, excluded: null,
    };
    if (!asOf || !bars.length) return { ...base, excluded: "no sessions on or before the date" };
    if (bars.at(-1)!.date !== asOf) return { ...base, excluded: `no value on the benchmark's session ${asOf} (last ${bars.at(-1)!.date})` };

    const closes = bars.map((b) => b.close);
    const s50 = sma(closes, 50).at(-1) ?? null;
    const s200 = sma(closes, 200).at(-1) ?? null;
    const last = closes.at(-1)!;
    const trend = {
      aboveSma50: isNum(s50) ? last > s50 : null,
      aboveSma200: isNum(s200) ? last > s200 : null,
      sma50AboveSma200: isNum(s50) && isNum(s200) ? s50 > s200 : null,
    };

    const pairs = alignByDate(bars, bench);
    const sc = pairs.map(([x]) => x.close);
    const bc = pairs.map(([, y]) => y.close);
    const n = pairs.length;
    const returns = nullWindows();
    const relative = nullWindows();
    for (const [w, len] of Object.entries(RETURN_WINDOWS) as Array<[ReturnWindow, number]>) {
      if (n > len) {
        const r = (sc[n - 1]! / sc[n - 1 - len]! - 1) * 100;
        const rb = (bc[n - 1]! / bc[n - 1 - len]! - 1) * 100;
        returns[w] = r;
        relative[w] = r - rb;
      }
    }
    const rs = sc.map((x, i) => x / bc[i]!);
    const rsAvg = sma(rs, o.rsAverage);
    const trendAt = (i: number) => (i >= 0 && isNum(rsAvg[i]) ? (100 * rs[i]!) / rsAvg[i]! : null);
    const rsTrend = trendAt(n - 1);
    const before = trendAt(n - 1 - o.rsMomentumLookback);
    const rsMomentum = isNum(rsTrend) && isNum(before) ? (100 * rsTrend) / before : null;
    const quadrant = isNum(rsTrend) && isNum(rsMomentum) ? quadrantOf(rsTrend, rsMomentum) : null;
    return { ...base, returns, relative, rsTrend, rsMomentum, quadrant, trend };
  });

  // Score: the mean percentile of relative return over the score windows, among ranked sectors.
  const live = rows.filter((r) => r.excluded == null);
  const perWindow = new Map<ReturnWindow, Map<string, number>>();
  for (const w of o.scoreWindows) {
    const have = live.filter((r) => isNum(r.relative[w]));
    if (have.length < o.minSectorsPerWindow) {
      if (have.length) notes.push(`${w} left out of the score: only ${have.length} sectors have that much history`);
      continue;
    }
    const pct = percentiles(have.map((r) => r.relative[w]!));
    perWindow.set(w, new Map(have.map((r, i) => [r.name, pct[i]!])));
  }
  for (const r of live) {
    const ps = [...perWindow.values()].map((m) => m.get(r.name)).filter(isNum);
    r.score = ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : null;
    if (r.score == null) r.excluded = "too little history for any scored window";
  }
  const ranked = live.filter((r) => r.score != null).sort((a, b) => b.score! - a.score! || a.name.localeCompare(b.name));
  ranked.forEach((r, i) => (r.rank = i + 1));
  const q = Math.max(1, Math.ceil(ranked.length / 4));
  const others = rows.filter((r) => r.rank == null).sort((a, b) => a.name.localeCompare(b.name));
  return {
    asOf,
    benchmark: benchmark.name,
    sectors: [...ranked, ...others],
    leading: ranked.length >= 4 ? ranked.slice(0, q).map((r) => r.name) : [],
    lagging: ranked.length >= 4 ? ranked.slice(-q).map((r) => r.name) : [],
    notes,
  };
}
