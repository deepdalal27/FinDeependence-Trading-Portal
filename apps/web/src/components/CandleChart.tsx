"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
} from "lightweight-charts";

export interface ChartBar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ChartPlan {
  key: string;
  label: string;
  stop: number;
  entryLow: number | null;
  entryHigh: number | null;
  target1: number | null;
  target2: number | null;
}

export interface ChartEvent {
  time: string;
  text: string;
  /** A price change the data has no factor for (demerger, rights): the series is not continuous there. */
  unadjusted: boolean;
}

const C = {
  up: "#12b382",
  down: "#ec5542",
  gold: "#c8a55a",
  ink: "#e7ebf3",
  ink2: "#a3aec2",
  ink3: "#8793ab",
  line: "#233049",
  panel: "#131b2b",
  ma20: "#5f9ddc",
  ma50: "#b59348",
  ma200: "#a781e2",
};

const RANGES = [
  { key: "3M", sessions: 63 },
  { key: "6M", sessions: 126 },
  { key: "1Y", sessions: 250 },
  { key: "2Y", sessions: 500 },
] as const;

function sma(values: number[], n: number): Array<number | null> {
  const out: Array<number | null> = [];
  let sum = 0;
  values.forEach((v, i) => {
    sum += v;
    if (i >= n) sum -= values[i - n]!;
    out.push(i >= n - 1 ? sum / n : null);
  });
  return out;
}

const fmt = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtVol = (v: number) =>
  v >= 1e7 ? `${(v / 1e7).toFixed(2)} Cr` : v >= 1e5 ? `${(v / 1e5).toFixed(2)} L` : v.toLocaleString("en-IN");

/**
 * Daily candles adjusted for splits and bonuses, volume beneath, the 20-, 50- and 200-session averages, and the
 * trade plan of one horizon drawn as price lines. Up sessions are hollow, down sessions filled, so direction does
 * not rest on colour alone.
 */
export function CandleChart({ bars, plans, events }: { bars: ChartBar[]; plans: ChartPlan[]; events: ChartEvent[] }) {
  const box = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const linesRef = useRef<IPriceLine[]>([]);
  const [range, setRange] = useState<(typeof RANGES)[number]["key"]>("6M");
  const [planKey, setPlanKey] = useState<string | null>(plans[0]?.key ?? null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const closes = useMemo(() => bars.map((b) => b.close), [bars]);
  const mas = useMemo(() => ({ ma20: sma(closes, 20), ma50: sma(closes, 50), ma200: sma(closes, 200) }), [closes]);

  useEffect(() => {
    const el = box.current;
    if (!el || !bars.length) return;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: C.panel }, textColor: C.ink3, fontFamily: "Barlow Semi Condensed, Barlow, sans-serif", fontSize: 11, panes: { separatorColor: C.line } },
      grid: { vertLines: { visible: false }, horzLines: { color: C.line } },
      rightPriceScale: { borderColor: C.line },
      timeScale: { borderColor: C.line, rightOffset: 4, minBarSpacing: 2 },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: C.ink3, labelBackgroundColor: "#33425f" }, horzLine: { color: C.ink3, labelBackgroundColor: "#33425f" } },
    });
    chartRef.current = chart;
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "rgba(0,0,0,0)",
      downColor: C.down,
      borderUpColor: C.up,
      borderDownColor: C.down,
      wickUpColor: C.up,
      wickDownColor: C.down,
      priceLineVisible: false,
      priceFormat: { type: "custom", formatter: (p: number) => fmt(p), minMove: 0.01 },
    });
    candleRef.current = candles;
    candles.setData(bars.map((b) => ({ time: b.time as Time, open: b.open, high: b.high, low: b.low, close: b.close })));
    for (const [key, color] of [
      ["ma20", C.ma20],
      ["ma50", C.ma50],
      ["ma200", C.ma200],
    ] as const) {
      const s = chart.addSeries(LineSeries, { color, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      s.setData(bars.map((b, i) => (mas[key][i] == null ? { time: b.time as Time } : { time: b.time as Time, value: mas[key][i]! })));
    }
    const vol = chart.addSeries(
      HistogramSeries,
      { priceFormat: { type: "custom", formatter: (v: number) => fmtVol(Math.round(v)) }, priceLineVisible: false, lastValueVisible: false },
      1,
    );
    vol.setData(bars.map((b, i) => ({ time: b.time as Time, value: b.volume, color: i && b.close < bars[i - 1]!.close ? "rgba(236,85,66,0.55)" : "rgba(18,179,130,0.5)" })));
    const panes = chart.panes();
    panes[0]?.setStretchFactor(3);
    panes[1]?.setStretchFactor(1);
    if (events.length) {
      createSeriesMarkers(
        candles,
        events.map((e) => ({ time: e.time as Time, position: "aboveBar" as const, shape: "arrowDown" as const, color: e.unadjusted ? C.gold : C.ink2, text: e.text })),
      );
    }
    const index = new Map(bars.map((b, i) => [b.time, i]));
    const onMove = (p: MouseEventParams) => setHoverIdx(p.time != null ? (index.get(String(p.time)) ?? null) : null);
    chart.subscribeCrosshairMove(onMove);
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      linesRef.current = [];
    };
  }, [bars, mas, events]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !bars.length) return;
    const n = RANGES.find((r) => r.key === range)!.sessions;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - n), to: bars.length + 3 });
  }, [range, bars]);

  useEffect(() => {
    const candles = candleRef.current;
    if (!candles) return;
    for (const l of linesRef.current) candles.removePriceLine(l);
    linesRef.current = [];
    const plan = plans.find((p) => p.key === planKey);
    if (!plan) return;
    const add = (price: number | null, color: string, title: string, style: LineStyle) => {
      if (price == null) return;
      linesRef.current.push(candles.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title }));
    };
    add(plan.stop, C.down, "Stop", LineStyle.Dashed);
    if (plan.entryLow != null && plan.entryHigh != null && Math.abs(plan.entryHigh - plan.entryLow) > 0.005) {
      add(plan.entryLow, C.gold, "Entry", LineStyle.Dotted);
      add(plan.entryHigh, C.gold, "", LineStyle.Dotted);
    } else add(plan.entryLow, C.gold, "Entry", LineStyle.Dotted);
    add(plan.target1, C.up, "T1", LineStyle.Dashed);
    add(plan.target2, C.up, "T2", LineStyle.Dashed);
  }, [planKey, plans, bars]);

  const i = hoverIdx ?? bars.length - 1;
  const b = bars[i];
  const prev = i > 0 ? bars[i - 1] : undefined;
  const chg = b && prev ? (b.close / prev.close - 1) * 100 : null;

  if (!bars.length) return <p className="px-4 py-10 text-center text-sm text-ink-3">No price history stored for this stock.</p>;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-2">
        <div className="flex gap-1" role="group" aria-label="Period">
          {RANGES.filter((r) => r.sessions <= bars.length + 40).map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setRange(r.key)}
              aria-pressed={range === r.key}
              className={`num rounded px-2 py-1 text-xs ${range === r.key ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"}`}
            >
              {r.key}
            </button>
          ))}
        </div>
        {plans.length ? (
          <div className="flex items-center gap-1 text-xs" role="group" aria-label="Plan shown">
            <span className="text-ink-3">Plan</span>
            {plans.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setPlanKey(planKey === p.key ? null : p.key)}
                aria-pressed={planKey === p.key}
                className={`rounded px-2 py-1 ${planKey === p.key ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"}`}
              >
                {p.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div>
        <div className="space-y-0.5 px-4 pb-1.5 text-[11px] leading-4" aria-live="off">
          {b ? (
            <div className="num flex flex-wrap gap-x-2.5 text-ink-3">
              <span className="text-ink-2">{b.time}</span>
              <span>O <span className="text-ink">{fmt(b.open)}</span></span>
              <span>H <span className="text-ink">{fmt(b.high)}</span></span>
              <span>L <span className="text-ink">{fmt(b.low)}</span></span>
              <span>C <span className="text-ink">{fmt(b.close)}</span></span>
              {chg != null ? <span className={chg > 0 ? "text-up" : chg < 0 ? "text-down" : ""}>{chg > 0 ? "+" : ""}{chg.toFixed(2)}%</span> : null}
              <span>Vol <span className="text-ink">{fmtVol(b.volume)}</span></span>
            </div>
          ) : null}
          <div className="num flex flex-wrap gap-x-2.5 text-ink-3">
            {([
              ["ma20", "SMA 20", C.ma20],
              ["ma50", "SMA 50", C.ma50],
              ["ma200", "SMA 200", C.ma200],
            ] as const).map(([k, label, color]) => (
              <span key={k} className="inline-flex items-center gap-1">
                <span className="inline-block h-0.5 w-3" style={{ background: color }} />
                {label} <span className="text-ink-2">{fmt(mas[k][i])}</span>
              </span>
            ))}
          </div>
        </div>
        <div ref={box} className="h-[340px] w-full sm:h-[440px]" role="img" aria-label="Daily candlestick chart with volume and moving averages" />
      </div>
    </div>
  );
}
