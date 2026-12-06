/**
 * Daily analytics from the stored data (no source calls): breadth of the stock universe, the market regime,
 * and sector strength, for NSE's sector indices and for equal-weight composites of each NSE sector.
 *
 * Incremental: breadth and regime are computed for sessions not stored yet plus the last few sessions again
 * (bars that arrive late, e.g. a backfill finishing, change them); `full` recomputes every session.
 */
import { addDays, type DataQualityIssue, type IsoDate } from "@fd/core";
import { adjustPriceBars } from "@fd/data";
import {
  listSymbolsWithBars, readClassificationsAsOf, readEquityBars, readExchangeAdvanceDecline, readIndexBars, readScalingActions, readUniverseBreadth,
  upsertMarketRegime, upsertSectorStrength, upsertUniverseBreadth, type SectorStrengthRow, type UniverseBreadthRow,
} from "@fd/db";
import {
  BreadthAccumulator, EqualWeightComposites, regimeSeries, sectorStrength, type BreadthPoint, type IndexBarLike, type RegimeReport, type SectorReport,
} from "@fd/quant";
import { BENCHMARK_INDEX, TRACKED_INDICES } from "./indices.js";
import { inRun, type JobDeps, type JobStats } from "./jobs.js";

/** Calendar days of bars read before the first session computed: covers 252 sessions plus holidays. */
export const LOOKBACK_CALENDAR_DAYS = 400;
/** Recent sessions recomputed on every run. */
export const RECOMPUTE_SESSIONS = 10;
/** Sessions of sector-strength history kept (about six months, for rotation trails). */
export const SECTOR_HISTORY_SESSIONS = 130;
/** Symbols read per query. */
const SYMBOL_CHUNK = 150;
/** Name of the equal-weight composite of every classified stock (the benchmark for sector composites). */
export const ALL_STOCKS_COMPOSITE = "All classified stocks";
/** Members a sector composite needs on a session. */
const MIN_COMPOSITE_MEMBERS = 3;

export const REGIME_INDICES = {
  vix: "India VIX",
  large: "Nifty 100",
  mid: "Nifty Midcap 150",
  small: "Nifty Smallcap 250",
  others: ["Nifty Bank", "Nifty Midcap 150", "Nifty Smallcap 250"],
} as const;

const EVERYTHING: [IsoDate, IsoDate] = ["1900-01-01", "2999-12-31"];

export interface AnalyticsOptions {
  full?: boolean;
}

export interface AnalyticsResult {
  latest: IsoDate | null;
  regime: RegimeReport | null;
  sectorIndices: SectorReport | null;
  thematicIndices: SectorReport | null;
  sectorComposites: SectorReport | null;
}

export async function runAnalytics(deps: JobDeps, opts: AnalyticsOptions = {}): Promise<JobStats & { result: AnalyticsResult }> {
  const result: AnalyticsResult = { latest: null, regime: null, sectorIndices: null, thematicIndices: null, sectorComposites: null };
  const stats = await inRun(deps, "analytics", { full: !!opts.full }, async (runId, stats, issues) => {
    const { db } = deps;
    const note = (key: string, code: string, message: string, severity: DataQualityIssue["severity"] = "WARNING") =>
      issues.push({ entity: "ANALYTICS", key, date: result.latest, code, severity, message });

    const bench = await readIndexBars(db, BENCHMARK_INDEX, ...EVERYTHING);
    if (!bench.length) {
      note("benchmark", "NO_BENCHMARK", `No ${BENCHMARK_INDEX} history stored: run the index load first`, "ERROR");
      return;
    }
    const calendar = bench.map((b) => b.date);
    const latest = calendar.at(-1)!;
    result.latest = latest;
    const stored = new Set((await readUniverseBreadth(db, ...EVERYTHING)).map((r) => r.date));
    const recent = new Set(calendar.slice(-RECOMPUTE_SESSIONS));
    const targets = calendar.filter((d) => opts.full || !stored.has(d) || recent.has(d));
    const wanted = new Set(targets);
    const sectorDates = calendar.slice(-SECTOR_HISTORY_SESSIONS).filter((d) => wanted.has(d));
    stats.sessions = targets.length;

    // ---- one pass over the stored stocks: universe breadth, sector composites and sector breadth ----
    const from = addDays(targets[0]!, -LOOKBACK_CALENDAR_DAYS);
    const classes = (await readClassificationsAsOf(db, latest)).filter((c) => c.listed && c.sector);
    const sectorOf = new Map(classes.map((c) => [c.symbol, c.sector!]));
    if (!classes.length) note("classification", "NO_CLASSIFICATION", "No stock classification stored yet: sector composites skipped");
    const scaling = await readScalingActions(db);
    const universe = new BreadthAccumulator();
    const bySector = new Map<string, BreadthAccumulator>();
    const composites = new EqualWeightComposites(calendar);
    const symbols = await listSymbolsWithBars(db, from, latest);
    stats.symbols = symbols.length;
    stats.barsRead = 0;
    for (let i = 0; i < symbols.length; i += SYMBOL_CHUNK) {
      const chunk = await readEquityBars(db, symbols.slice(i, i + SYMBOL_CHUNK), from, latest);
      for (const [symbol, bars] of chunk) {
        stats.barsRead += bars.length;
        const adjusted = adjustPriceBars(bars, scaling.get(symbol) ?? []).map((b) => ({ date: b.date, close: b.close }));
        universe.add(adjusted);
        const sector = sectorOf.get(symbol);
        if (!sector) continue;
        if (!bySector.has(sector)) bySector.set(sector, new BreadthAccumulator());
        bySector.get(sector)!.add(adjusted);
        composites.add([sector, ALL_STOCKS_COMPOSITE], adjusted);
      }
    }

    const points = universe.points().filter((p) => wanted.has(p.date));
    stats.breadthRows = await upsertUniverseBreadth(db, points.map(toRow), runId);
    if (!points.some((p) => p.date === latest)) note("breadth", "NO_BREADTH_LATEST", `No stock closes stored for ${latest}: breadth for it not computed`);

    // ---- market regime ----
    const breadth: BreadthPoint[] = await readUniverseBreadth(db, ...EVERYTHING);
    const idx = async (name: string): Promise<IndexBarLike[]> => (await readIndexBars(db, name, ...EVERYTHING)).map((b) => ({ date: b.date, high: b.high, low: b.low, close: b.close }));
    const others = await Promise.all(REGIME_INDICES.others.map(async (name) => ({ name, bars: await idx(name) })));
    const series = regimeSeries({
      benchmark: { name: BENCHMARK_INDEX, bars: bench.map((b) => ({ date: b.date, high: b.high, low: b.low, close: b.close })) },
      others: others.filter((o) => o.bars.length),
      vix: (await idx(REGIME_INDICES.vix)).map((b) => ({ date: b.date, close: b.close })),
      breadth,
      advanceDecline: await readExchangeAdvanceDecline(db, ...EVERYTHING),
      capSegments: { large: await idx(REGIME_INDICES.large), mid: await idx(REGIME_INDICES.mid), small: await idx(REGIME_INDICES.small) },
    });
    const regimeRows = series.filter((r) => wanted.has(r.date)).map((r) => ({
      date: r.date, benchmark: BENCHMARK_INDEX, label: r.label, score: r.score, trendScore: r.trend.score, breadthScore: r.breadth.score,
      volatilityState: r.volatility.state, leadership: r.leadership.state, sessionsInRegime: r.sessionsInRegime, since: r.since, report: r,
    }));
    stats.regimeRows = await upsertMarketRegime(db, regimeRows, runId);
    result.regime = series.at(-1) ?? null;

    // ---- sector strength: NSE's sector and thematic indices, against Nifty 50 ----
    const benchClose = { name: BENCHMARK_INDEX, bars: bench.map((b) => ({ date: b.date, close: b.close })) };
    const rows: SectorStrengthRow[] = [];
    for (const [kind, scheme] of [["sector", "SECTOR_INDEX"], ["thematic", "THEMATIC_INDEX"]] as const) {
      const list = (await Promise.all(TRACKED_INDICES.filter((t) => t.kind === kind).map(async (t) => ({ name: t.name, bars: (await idx(t.name)).map((b) => ({ date: b.date, close: b.close })) }))))
        .filter((s) => s.bars.length);
      for (const d of sectorDates) {
        const rep = sectorStrength(list, benchClose, { asOf: d });
        if (d === latest) result[scheme === "SECTOR_INDEX" ? "sectorIndices" : "thematicIndices"] = rep;
        for (const s of rep.sectors) rows.push(sectorRow(d, scheme, s, null, null, null));
      }
    }

    // ---- sector strength: equal-weight composites of NSE sectors, against all classified stocks ----
    const allSeries = composites.series(ALL_STOCKS_COMPOSITE, MIN_COMPOSITE_MEMBERS);
    if (allSeries.length) {
      const sectorSeries = composites.groups.filter((g) => g !== ALL_STOCKS_COMPOSITE).map((g) => {
        const points = composites.series(g, MIN_COMPOSITE_MEMBERS);
        return { name: g, bars: points, members: new Map(points.map((p) => [p.date, p.members])) };
      });
      const breadthAt = new Map([...bySector].map(([g, acc]) => [g, new Map(acc.points().map((p) => [p.date, p]))]));
      const pct = (part: number, whole: number) => (whole > 0 ? (100 * part) / whole : null);
      for (const d of sectorDates) {
        const rep = sectorStrength(sectorSeries, { name: ALL_STOCKS_COMPOSITE, bars: allSeries }, { asOf: d });
        if (d === latest) result.sectorComposites = rep;
        for (const s of rep.sectors) {
          const b = breadthAt.get(s.name)?.get(d);
          const members = sectorSeries.find((x) => x.name === s.name)?.members.get(d) ?? null;
          rows.push(sectorRow(d, "SECTOR_EQUAL_WEIGHT", s, members, b ? pct(b.above50, b.with50) : null, b ? pct(b.above200, b.with200) : null));
        }
      }
    } else if (classes.length) note("composites", "NO_COMPOSITES", "Too few classified stocks with stored closes for equal-weight sector composites");
    stats.sectorRows = await upsertSectorStrength(db, rows, runId);

    const r = result.regime;
    deps.log?.(
      `analytics: ${latest} regime ${r?.label ?? "n/a"}${r?.score != null ? ` (score ${r.score.toFixed(0)})` : ""}; ` +
        `${points.length} breadth sessions from ${symbols.length} stocks; leading sector indices: ${result.sectorIndices?.leading.join(", ") || "n/a"}`,
    );
  });
  return { ...stats, result };
}

function toRow(p: BreadthPoint): UniverseBreadthRow {
  const { date, traded, advances, declines, unchanged, with50, above50, with200, above200, with252, newHighs, newLows } = p;
  return { date, traded, advances, declines, unchanged, with50, above50, with200, above200, with252, newHighs, newLows };
}

function sectorRow(
  date: IsoDate,
  scheme: SectorStrengthRow["scheme"],
  s: SectorReport["sectors"][number],
  members: number | null,
  above50Pct: number | null,
  above200Pct: number | null,
): SectorStrengthRow {
  return {
    date, scheme, name: s.name, rank: s.rank, score: s.score, quadrant: s.quadrant, rsTrend: s.rsTrend, rsMomentum: s.rsMomentum,
    relative3m: s.relative["3M"], members, above50Pct, above200Pct, detail: s,
  };
}
