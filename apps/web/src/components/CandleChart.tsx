"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "@/lib/theme-client";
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

/**
 * The chart's colours: the theme's CSS variables (globals.css) as they are now, read when the chart is drawn because a
 * canvas cannot follow CSS by itself. The chart is drawn again when the theme changes.
 */
function chartColors() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(`--color-${name}`).trim();
  return {
    up: v("up"),
    down: v("down"),
    gold: v("gold"),
    ink2: v("ink-2"),
    ink3: v("ink-3"),
    line: v("line"),
    lineStrong: v("line-strong"),
    panel: v("panel"),
    ma20: v("ma20"),
    ma50: v("ma50"),
    ma200: v("ma200"),
  };
}

/** A #rrggbb colour at an opacity, as rgba() (the chart's own colour parser does not read #rrggbbaa). */
function rgba(hex: string, alpha: number) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  return m ? `rgba(${parseInt(m[1]!, 16)},${parseInt(m[2]!, 16)},${parseInt(m[3]!, 16)},${alpha})` : hex;
}

/** The averages' legend swatches follow the theme through CSS. */
const MA_SWATCH = { ma20: "var(--color-ma20)", ma50: "var(--color-ma50)", ma200: "var(--color-ma200)" } as const;

const RANGES = [
  { key: "3M", sessions: 63, label: "3 months" },
  { key: "6M", sessions: 126, label: "6 months" },
  { key: "1Y", sessions: 250, label: "1 year" },
  { key: "2Y", sessions: 500, label: "2 years" },
] as const;

const SEG_BUTTON = "rounded-[7px] px-2.5 py-1 text-xs transition-colors";
const SEG_ON = "bg-raised font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)]";
const SEG_OFF = "text-ink-3 hover:text-ink";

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
  const theme = useTheme();

  const closes = useMemo(() => bars.map((b) => b.close), [bars]);
  const mas = useMemo(() => ({ ma20: sma(closes, 20), ma50: sma(closes, 50), ma200: sma(closes, 200) }), [closes]);

  useEffect(() => {
    const el = box.current;
    if (!el || !bars.length) return;
    const C = chartColors();
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: C.panel }, textColor: C.ink3, fontFamily: getComputedStyle(el).fontFamily, fontSize: 11, panes: { separatorColor: C.line } },
      grid: { vertLines: { visible: false }, horzLines: { color: C.line } },
      rightPriceScale: { borderColor: C.line },
      timeScale: { borderColor: C.line, rightOffset: 4, minBarSpacing: 2 },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: C.ink3, labelBackgroundColor: C.lineStrong }, horzLine: { color: C.ink3, labelBackgroundColor: C.lineStrong } },
      // The mouse wheel and vertical swipes scroll the page, not the chart (it sits in a long page). Dragging pans,
      // pinching or dragging an axis zooms, and the period buttons set the range.
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true, axisDoubleClickReset: true },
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
    const volDown = rgba(C.down, 0.5);
    const volUp = rgba(C.up, 0.45);
    vol.setData(bars.map((b, i) => ({ time: b.time as Time, value: b.volume, color: i && b.close < bars[i - 1]!.close ? volDown : volUp })));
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
  }, [bars, mas, events, theme]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !bars.length) return;
    const n = RANGES.find((r) => r.key === range)!.sessions;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - n), to: bars.length + 3 });
  }, [range, bars, theme]);

  useEffect(() => {
    const candles = candleRef.current;
    if (!candles) return;
    for (const l of linesRef.current) candles.removePriceLine(l);
    linesRef.current = [];
    const plan = plans.find((p) => p.key === planKey);
    if (!plan) return;
    const C = chartColors();
    const add = (price: number | null, color: string, title: string, style: LineStyle) => {
      if (price == null) return;
      linesRef.current.push(candles.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title }));
    };
    add(plan.stop, C.down, "Stop", LineStyle.Dashed);
    if (plan.entryLow != null && plan.entryHigh != null && Math.abs(plan.entryHigh - plan.entryLow) > 0.005) {
      add(plan.entryLow, C.gold, "Entry", LineStyle.Dotted);
      add(plan.entryHigh, C.gold, "", LineStyle.Dotted);
    } else add(plan.entryLow, C.gold, "Entry", LineStyle.Dotted);
    add(plan.target1, C.up, "Target 1", LineStyle.Dashed);
    add(plan.target2, C.up, "Target 2", LineStyle.Dashed);
  }, [planKey, plans, bars, theme]);

  const i = hoverIdx ?? bars.length - 1;
  const b = bars[i];
  const prev = i > 0 ? bars[i - 1] : undefined;
  const chg = b && prev ? (b.close / prev.close - 1) * 100 : null;

  if (!bars.length) return <p className="px-4 py-10 text-center text-sm text-ink-3">No price history stored for this stock.</p>;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-2.5 sm:px-5">
        <div className="seg" role="group" aria-label="Period shown">
          {RANGES.filter((r) => r.sessions <= bars.length + 40).map((r) => (
            <button key={r.key} type="button" onClick={() => setRange(r.key)} aria-pressed={range === r.key} aria-label={r.label} className={`num ${SEG_BUTTON} ${range === r.key ? SEG_ON : SEG_OFF}`}>
              {r.key}
            </button>
          ))}
        </div>
        {plans.length ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-ink-3" id="plan-shown">
              Plan on the chart
            </span>
            <div className="seg" role="group" aria-labelledby="plan-shown">
              {plans.map((p) => (
                <button key={p.key} type="button" onClick={() => setPlanKey(planKey === p.key ? null : p.key)} aria-pressed={planKey === p.key} className={`${SEG_BUTTON} ${planKey === p.key ? SEG_ON : SEG_OFF}`}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      <div>
        <div className="space-y-0.5 px-4 pb-2 text-2xs sm:px-5" aria-live="off">
          {b ? (
            <div className="num flex flex-wrap gap-x-3 text-ink-3">
              <span className="text-ink-2">{b.time}</span>
              <span>Open <span className="text-ink">{fmt(b.open)}</span></span>
              <span>High <span className="text-ink">{fmt(b.high)}</span></span>
              <span>Low <span className="text-ink">{fmt(b.low)}</span></span>
              <span>Close <span className="text-ink">{fmt(b.close)}</span></span>
              {chg != null ? <span className={chg > 0 ? "text-up" : chg < 0 ? "text-down" : ""}>{chg > 0 ? "+" : ""}{chg.toFixed(2)}%</span> : null}
              <span>Volume <span className="text-ink">{fmtVol(b.volume)}</span></span>
            </div>
          ) : null}
          <div className="num flex flex-wrap gap-x-3 text-ink-3">
            {([
              ["ma20", "20-day average", MA_SWATCH.ma20],
              ["ma50", "50-day", MA_SWATCH.ma50],
              ["ma200", "200-day", MA_SWATCH.ma200],
            ] as const).map(([k, label, color]) => (
              <span key={k} className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-3 rounded-full" style={{ background: color }} />
                {label} <span className="text-ink-2">{fmt(mas[k][i])}</span>
              </span>
            ))}
          </div>
        </div>
        <div ref={box} className="h-[340px] w-full sm:h-[440px]" role="img" aria-label="Daily candlestick chart with volume and the 20-, 50- and 200-day averages" />
      </div>
    </div>
  );
}
