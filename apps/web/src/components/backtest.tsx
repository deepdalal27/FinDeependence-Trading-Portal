import type { ReactNode } from "react";
import type { CurveStats, TradeStats } from "@fd/quant";
import type { BacktestSummary, CurvePoint, YearEnd } from "@/lib/server/queries";
import { TONE_TEXT, formatDate, int, pct, toneOf, type Tone } from "@/lib/format";
import { dateRange, quarterWeighted } from "@/lib/backtest";
import { LineChart, type LineSeries } from "./LineChart";

export const EXIT_LABEL: Record<string, string> = {
  STOP: "Stop",
  BREAKEVEN_STOP: "Stop at entry, after the first target",
  TARGET1: "First target",
  TARGET2: "Second target",
  TIME: "Time stop",
  DELISTED: "Stock stopped trading",
  OPEN: "Still open",
};

export const NO_ENTRY_LABEL: Record<string, string> = {
  CLOSED_ABOVE_ZONE: "Closed above the entry zone first",
  CLOSED_BELOW_STOP: "Closed below the stop first",
  NO_BREAKOUT: "No breakout close in time",
  OPENED_ABOVE_ZONE: "Opened above the zone after the breakout",
  NOT_FILLED: "Pullback limit not reached in time",
  GAP_BELOW_STOP: "Opened at or below the stop",
  NO_DATA: "No later sessions",
};

const share = (v: number | null | undefined, digits = 1) => (v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`);

/** Up when the whole interval is above the reference, down when below, otherwise no direction. */
const intervalTone = (lo: number | null, hi: number | null, ref: number): Tone => (lo != null && lo > ref ? "up" : hi != null && hi < ref ? "down" : "muted");

const BAR: Record<Tone, string> = { up: "bg-up", down: "bg-down", hold: "bg-ink-2", warn: "bg-warn", muted: "bg-ink-2" };

function niceScale(values: number[], include: number[]): { lo: number; hi: number; ticks: number[] } {
  const vals = [...values, ...include].filter((v) => Number.isFinite(v));
  if (!vals.length) return { lo: 0, hi: 1, ticks: [0, 1] };
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (hi === lo) {
    lo -= 1;
    hi += 1;
  }
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 1e6; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
  return { lo, hi, ticks };
}

export interface IntervalRow {
  key: string;
  label: ReactNode;
  /** Shown as a tooltip on the label (exact dates, definitions). */
  title?: string;
  trades: number | null;
  winRate?: number | null;
  value: number | null;
  low: number | null;
  high: number | null;
}

/**
 * Estimates with their 95% intervals, as numbers and as a dot and whisker on one shared scale. For returns
 * (`kind` "return", percent) the reference line is zero and a whisker wholly above or below it is coloured; rates
 * (`kind` "rate", 0 to 1) carry no direction.
 */
export function IntervalTable({
  rows,
  head,
  valueHead,
  kind,
  showWin = false,
  note,
}: {
  rows: IntervalRow[];
  head: string;
  valueHead: string;
  kind: "return" | "rate";
  showWin?: boolean;
  note?: ReactNode;
}) {
  const ref = kind === "return" ? 0 : null;
  const k = kind === "rate" ? 100 : 1;
  const ends = rows.flatMap((r) => [r.low, r.high, r.value]).filter((v): v is number => v != null).map((v) => v * k);
  const { lo, hi, ticks } = niceScale(ends, ref == null ? [] : [ref]);
  const x = (v: number) => ((v * k - lo) / (hi - lo || 1)) * 100;
  const fmt = (v: number | null) => (kind === "rate" ? share(v) : pct(v, 2));
  const tick = (t: number) => (kind === "rate" ? `${t}%` : `${t > 0 ? "+" : ""}${t}%`);
  return (
    <div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-xs text-ink-3">
            <th scope="col" className="px-4 py-2 sm:px-5 text-left font-normal">{head}</th>
            <th scope="col" className="px-2.5 py-2 text-right font-normal">Trades</th>
            {showWin ? <th scope="col" className="hidden px-2.5 py-2 text-right font-normal sm:table-cell">Win rate</th> : null}
            <th scope="col" className="px-2.5 py-2 text-right font-normal">{valueHead}</th>
            <th scope="col" className="w-[34%] py-2 pr-4 pl-3 sm:pr-5 font-normal">
              <span className="relative block h-4" aria-hidden="true">
                <span className="num absolute top-0 left-0 text-2xs">{tick(lo)}</span>
                <span className="num absolute top-0 right-0 text-2xs">{tick(hi)}</span>
                {ref != null && (ref * k - lo) / (hi - lo) > 0.22 && (ref * k - lo) / (hi - lo) < 0.78 ? (
                  <span className="num absolute top-0 -translate-x-1/2 text-2xs" style={{ left: `${((ref * k - lo) / (hi - lo)) * 100}%` }}>
                    {tick(ref * k)}
                  </span>
                ) : null}
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const tone = ref == null ? "muted" : intervalTone(r.low, r.high, ref);
            return (
              <tr key={r.key} className="border-t border-line first:border-t-0">
                <td className="px-4 py-2 sm:px-5 text-ink-2" title={r.title}>
                  {r.label}
                </td>
                <td className="num px-2.5 py-2 text-right text-ink-2">{int(r.trades)}</td>
                {showWin ? <td className="num hidden px-2.5 py-2 text-right text-ink-2 sm:table-cell">{share(r.winRate)}</td> : null}
                <td className="num px-2.5 py-2 text-right whitespace-nowrap">
                  <span className={ref == null ? "text-ink" : TONE_TEXT[tone === "muted" ? "muted" : tone]}>{r.value == null ? "—" : fmt(r.value)}</span>
                  {r.low != null && r.high != null ? (
                    <span className="block text-2xs text-ink-3">
                      {fmt(r.low)} to {fmt(r.high)}
                    </span>
                  ) : null}
                </td>
                <td className="py-2 pr-4 pl-3 sm:pr-5">
                  <span className="relative block h-3" aria-hidden="true">
                    {ticks.map((t) => (
                      <span key={t} className={`absolute inset-y-0 w-px ${t === ref ? "bg-line-strong" : "bg-line"}`} style={{ left: `${((t - lo) / (hi - lo)) * 100}%` }} />
                    ))}
                    {r.low != null && r.high != null ? (
                      <span
                        className={`absolute top-1/2 h-0.5 -translate-y-1/2 rounded-full ${BAR[tone]}`}
                        style={{ left: `${x(r.low)}%`, width: `${Math.max(0.5, x(r.high) - x(r.low))}%` }}
                      />
                    ) : null}
                    {r.value != null ? (
                      <span
                        className={`absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-panel ${tone === "muted" ? "bg-ink" : BAR[tone]}`}
                        style={{ left: `${x(r.value)}%` }}
                      />
                    ) : null}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {note ? <p className="border-t border-line px-4 py-2.5 text-2xs text-ink-3 sm:px-5">{note}</p> : null}
    </div>
  );
}

/** Rows of an IntervalTable from a group of trade statistics, largest group first unless `order` is given. */
export function statRows(groups: Record<string, TradeStats>, label: (k: string) => string, order?: string[]): IntervalRow[] {
  const keys = order ? order.filter((k) => groups[k]) : Object.keys(groups).sort((a, b) => groups[b]!.trades - groups[a]!.trades);
  return keys.map((k) => {
    const s = groups[k]!;
    return { key: k, label: label(k), trades: s.trades, winRate: s.winRate, value: s.expectancyPct, low: s.expectancyLowPct, high: s.expectancyHighPct };
  });
}

function Fig({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="figure mt-0.5 text-[18px] leading-6 font-semibold text-ink">{value}</dd>
      {sub ? <dd className="mt-0.5 text-2xs text-ink-3">{sub}</dd> : null}
    </div>
  );
}

/** The run's trade statistics in a grid: every figure after costs. */
export function TradeFigures({ s }: { s: BacktestSummary }) {
  const o = s.overall;
  const q = quarterWeighted(s.byFold);
  const ex = s.excessVsBenchmark;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-4 px-4 pb-5 text-sm sm:grid-cols-3 sm:px-5 xl:grid-cols-4">
      <Fig label="Closed trades" value={int(o.trades)} sub={s.open ? `${int(s.open)} still open at the end` : undefined} />
      <Fig label="Expectancy a trade" value={<span className={TONE_TEXT[toneOf(o.expectancyPct)]}>{pct(o.expectancyPct)}</span>} sub={`95% interval ${pct(o.expectancyLowPct)} to ${pct(o.expectancyHighPct)}`} />
      <Fig label="Against Nifty 50, a trade" value={<span className={TONE_TEXT[toneOf(ex.meanPct)]}>{pct(ex.meanPct)}</span>} sub={`95% interval ${pct(ex.lowPct)} to ${pct(ex.highPct)}`} />
      <Fig label="Weighted by quarter" value={<span className={TONE_TEXT[toneOf(q.mean)]}>{pct(q.mean)}</span>} sub={`${q.positive} of ${q.total} quarters positive`} />
      <Fig label="Win rate" value={share(o.winRate)} sub={`95% interval ${share(o.winRateLow)} to ${share(o.winRateHigh)}`} />
      <Fig label="Average win, average loss" value={`${pct(o.averageWinPct)}, ${pct(o.averageLossPct)}`} />
      <Fig label="Profit factor" value={o.profitFactor == null ? "—" : o.profitFactor.toFixed(2)} sub="gross profit ÷ gross loss" />
      <Fig label="Average holding" value={o.averageSessions == null ? "—" : `${o.averageSessions.toFixed(0)} sessions`} />
    </dl>
  );
}

const RUPEE_LAKH = (v: number | null | undefined) => (v == null ? "—" : `₹${(v / 1e5).toLocaleString("en-IN", { maximumFractionDigits: 2 })} lakh`);

/** The portfolio's curve measures beside Nifty 50's over the same sessions. */
export function PortfolioTable({ p, b }: { p: CurveStats | null; b: CurveStats | null }) {
  const dd = (c: CurveStats | null) => (c == null ? "—" : pct(-c.maxDrawdownPct, 1));
  const ddDates = (c: CurveStats | null) => (c?.maxDrawdownStart && c.maxDrawdownEnd ? dateRange(c.maxDrawdownStart, c.maxDrawdownEnd) : null);
  const rows: Array<[string, (c: CurveStats | null) => ReactNode]> = [
    ["Total return", (c) => pct(c?.totalReturnPct, 1)],
    ["A year (CAGR)", (c) => pct(c?.cagrPct, 1)],
    ["Volatility, a year", (c) => (c?.volatilityPct == null ? "—" : `${c.volatilityPct.toFixed(1)}%`)],
    ["Sharpe ratio", (c) => (c?.sharpe == null ? "—" : c.sharpe.toFixed(2))],
    ["Sortino ratio", (c) => (c?.sortino == null ? "—" : c.sortino.toFixed(2))],
    [
      "Largest drawdown",
      (c) => (
        <>
          {dd(c)}
          {ddDates(c) ? <span className="block text-2xs text-ink-3">{ddDates(c)}</span> : null}
        </>
      ),
    ],
    ["Calmar ratio", (c) => (c?.calmar == null ? "—" : c.calmar.toFixed(2))],
  ];
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line text-xs text-ink-3">
          <th scope="col" className="px-4 py-2 sm:px-5 text-left font-normal">Measure</th>
          <th scope="col" className="px-2.5 py-2 text-right font-normal">Portfolio</th>
          <th scope="col" className="px-4 py-2 sm:px-5 text-right font-normal">Nifty 50</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, f]) => (
          <tr key={label} className="border-t border-line align-top first:border-t-0">
            <th scope="row" className="px-4 py-2 sm:px-5 text-left font-normal text-ink-2">{label}</th>
            <td className="num px-2.5 py-2 text-right text-ink">{f(p)}</td>
            <td className="num px-4 py-2 sm:px-5 text-right text-ink-2">{f(b)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** How the portfolio was run: its settings, what it took and skipped, its turnover and charges. */
export function PortfolioFacts({ s }: { s: BacktestSummary }) {
  const p = s.portfolio;
  const set = p.settings;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-4 px-4 pb-5 text-sm sm:grid-cols-3 sm:px-5">
      <Fig label="Starting capital" value={RUPEE_LAKH(set?.capital)} />
      <Fig label="Risk a trade" value={set ? `${set.riskPerTradePct}% of equity` : "—"} sub="from the entry-to-stop distance" />
      <Fig label="Limits" value={set ? `${set.maxPositions} positions` : "—"} sub={set ? `at most ${set.maxPositionPct}% in one stock` : undefined} />
      <Fig label="Trades taken" value={int(p.taken)} sub={`${int(p.skipped.maxPositions)} skipped with every position open${p.skipped.cash ? `, ${int(p.skipped.cash)} for cash` : ""}${p.skipped.size ? `, ${int(p.skipped.size)} too small` : ""}`} />
      <Fig label="Invested on average" value={p.exposurePct == null ? "—" : `${p.exposurePct.toFixed(0)}% of equity`} />
      <Fig label="Turnover" value={p.turnoverPct == null ? "—" : `${int(p.turnoverPct)}% a year`} sub={`charges ${RUPEE_LAKH(p.charges)}`} />
    </dl>
  );
}

/** The portfolio (indexed to 100) and its drawdown, against Nifty 50 on the same sessions. */
export function EquityCharts({ points, compact = false }: { points: CurvePoint[]; compact?: boolean }) {
  const v0 = points[0]?.value;
  const n0 = points.find((p) => p.nifty != null)?.nifty;
  if (!v0 || points.length < 2) return null;
  const equity: LineSeries[] = [
    { key: "p", label: "Portfolio", color: "var(--color-teal)", points: points.map((p) => ({ date: p.date, value: (p.value / v0) * 100 })) },
    {
      key: "n",
      label: "Nifty 50",
      color: "var(--color-ink-2)",
      dashed: true,
      points: points.map((p) => ({ date: p.date, value: p.nifty != null && n0 ? (p.nifty / n0) * 100 : null })),
    },
  ];
  const drawdown: LineSeries[] = [
    { key: "p", label: "Portfolio", color: "var(--color-teal)", points: points.map((p) => ({ date: p.date, value: p.drawdownPct })) },
    { key: "n", label: "Nifty 50", color: "var(--color-ink-2)", dashed: true, points: points.map((p) => ({ date: p.date, value: p.niftyDrawdownPct })) },
  ];
  const last = equity.map((s) => s.points.at(-1)?.value ?? null);
  return (
    <div className="px-2 pb-2 sm:px-3">
      <LineChart
        series={equity}
        height={compact ? 170 : 240}
        format="index100"
        baseline={100}
        ariaLabel={`Portfolio and Nifty 50 indexed to 100 from ${formatDate(points[0]!.date)} to ${formatDate(points.at(-1)!.date)}: portfolio ends at ${last[0]?.toFixed(0) ?? "—"}, Nifty 50 at ${last[1]?.toFixed(0) ?? "—"}.`}
      />
      {compact ? null : (
        <>
          <h3 className="mt-4 px-2 font-sans text-xs font-normal text-ink-3">Drawdown: fall from the highest value so far</h3>
          <LineChart
            series={drawdown}
            height={130}
            format="percent0"
            baseline={0}
            ariaLabel={`Drawdowns of the portfolio and of Nifty 50: deepest ${Math.min(...points.map((p) => p.drawdownPct)).toFixed(1)}% and ${Math.min(...points.map((p) => p.niftyDrawdownPct ?? 0)).toFixed(1)}%.`}
          />
        </>
      )}
    </div>
  );
}

/** Calendar-year returns of the portfolio and of Nifty 50, from each year's last session. */
export function YearTable({ ends }: { ends: YearEnd[] }) {
  const out: Array<{ year: string; from: string; to: string; p: number | null; n: number | null }> = [];
  for (let i = 1; i < ends.length; i++) {
    const a = ends[i - 1]!;
    const e = ends[i]!;
    out.push({
      year: e.year,
      from: a.date,
      to: e.date,
      p: a.value ? (e.value / a.value - 1) * 100 : null,
      n: a.nifty && e.nifty != null ? (e.nifty / a.nifty - 1) * 100 : null,
    });
  }
  if (!out.length) return null;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line text-xs text-ink-3">
          <th scope="col" className="px-4 py-2 sm:px-5 text-left font-normal">Year</th>
          <th scope="col" className="px-2.5 py-2 text-right font-normal">Portfolio</th>
          <th scope="col" className="px-2.5 py-2 text-right font-normal">Nifty 50</th>
          <th scope="col" className="px-4 py-2 sm:px-5 text-right font-normal">Difference</th>
        </tr>
      </thead>
      <tbody>
        {out.map((r, i) => {
          const partial = i === 0 || i === out.length - 1;
          const diff = r.p != null && r.n != null ? r.p - r.n : null;
          return (
            <tr key={r.year} className="border-t border-line first:border-t-0">
              <th scope="row" className="px-4 py-2 sm:px-5 text-left font-normal text-ink-2">
                {r.year}
                {partial ? <span className="ml-1.5 text-2xs text-ink-3">{i === 0 ? `from ${formatDate(r.from, { year: false })}` : `to ${formatDate(r.to, { year: false })}`}</span> : null}
              </th>
              <td className={`num px-2.5 py-2 text-right ${TONE_TEXT[toneOf(r.p)]}`}>{pct(r.p, 1)}</td>
              <td className={`num px-2.5 py-2 text-right ${TONE_TEXT[toneOf(r.n)]}`}>{pct(r.n, 1)}</td>
              <td className={`num px-4 py-2 sm:px-5 text-right ${TONE_TEXT[toneOf(diff)]}`}>{diff == null ? "—" : `${pct(diff, 1).replace("%", "")} pts`}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Counts with their share of the total, largest first. */
export function CountTable({ counts, labels, head }: { counts: Record<string, number>; labels: Record<string, string>; head: string }) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((a, [, n]) => a + n, 0);
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line text-xs text-ink-3">
          <th scope="col" className="px-4 py-2 sm:px-5 text-left font-normal">{head}</th>
          <th scope="col" className="px-2.5 py-2 text-right font-normal">Count</th>
          <th scope="col" className="px-4 py-2 sm:px-5 text-right font-normal">Share</th>
        </tr>
      </thead>
      <tbody>
        {entries.map(([k, n]) => (
          <tr key={k} className="border-t border-line first:border-t-0">
            <th scope="row" className="px-4 py-2 sm:px-5 text-left font-normal text-ink-2">{labels[k] ?? k}</th>
            <td className="num px-2.5 py-2 text-right text-ink">{int(n)}</td>
            <td className="num px-4 py-2 sm:px-5 text-right text-ink-2">{total ? `${((n / total) * 100).toFixed(1)}%` : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
