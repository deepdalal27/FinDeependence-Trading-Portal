"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatDate } from "@/lib/format";

/** How the y values are written (a function cannot cross from the server to this client component). */
export type ValueFormat = "percent0" | "percent1" | "index100" | "number2";

const FORMATS: Record<ValueFormat, (v: number) => string> = {
  percent0: (v) => `${Math.round(v)}%`,
  percent1: (v) => `${v.toFixed(1)}%`,
  index100: (v) => v.toFixed(0),
  number2: (v) => v.toLocaleString("en-IN", { maximumFractionDigits: 2 }),
};

export interface LineSeries {
  key: string;
  label: string;
  color: string;
  /** Dashed lines tell series apart without colour (a benchmark, a reference). */
  dashed?: boolean;
  points: Array<{ date: string; value: number | null }>;
}

/**
 * A small line chart drawn at the container's real width: recessive grid, one y-axis, labels at the line ends,
 * and a crosshair with every series' value on hover or touch. All series share the dates of the first one.
 */
export function LineChart({
  series,
  height = 180,
  format: formatKind,
  domain,
  baseline,
  ariaLabel,
}: {
  series: LineSeries[];
  height?: number;
  format: ValueFormat;
  /** Fixed y range (for percentages 0–100); otherwise the data's range with a margin. */
  domain?: [number, number];
  /** A reference level drawn as a solid line (zero, 50%). */
  baseline?: number;
  ariaLabel: string;
}) {
  const format = FORMATS[formatKind];
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dates = useMemo(() => series[0]?.points.map((p) => p.date) ?? [], [series]);
  const [lo, hi] = useMemo(() => {
    if (domain) return domain;
    const vals = series.flatMap((s) => s.points.map((p) => p.value)).filter((v): v is number => v != null && Number.isFinite(v));
    if (baseline != null) vals.push(baseline);
    if (!vals.length) return [0, 1];
    const a = Math.min(...vals);
    const b = Math.max(...vals);
    const m = (b - a) * 0.08 || Math.abs(b) * 0.05 || 1;
    return [a - m, b + m];
  }, [series, domain, baseline]);

  const padL = 44;
  const padR = series.length > 1 ? 92 : 12;
  const padT = 10;
  const padB = 22;
  const w = Math.max(0, width - padL - padR);
  const h = height - padT - padB;
  const n = dates.length;
  const x = (i: number) => padL + (n <= 1 ? 0 : (i / (n - 1)) * w);
  const y = (v: number) => padT + h - ((v - lo) / (hi - lo || 1)) * h;
  const ticks = niceTicks(lo, hi, 4);
  const timeTicks = dateTicks(dates, Math.max(2, Math.floor(w / 90)));

  const path = (s: LineSeries) => {
    let d = "";
    let pen = false;
    s.points.forEach((p, i) => {
      if (p.value == null || !Number.isFinite(p.value)) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  // End labels, pushed apart so they never overlap.
  const ends = series
    .map((s) => {
      const last = [...s.points].reverse().find((p) => p.value != null);
      return last?.value != null ? { s, v: last.value, y: y(last.value) } : null;
    })
    .filter((e): e is NonNullable<typeof e> => e != null)
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i]!.y - ends[i - 1]!.y < 14) ends[i]!.y = ends[i - 1]!.y + 14;

  const onMove = (clientX: number) => {
    const el = ref.current;
    if (!el || n < 2) return;
    const rx = clientX - el.getBoundingClientRect().left;
    const i = Math.round(((rx - padL) / (w || 1)) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  return (
    <div ref={ref} className="relative w-full select-none" style={{ height }}>
      {width > 0 && n > 1 ? (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={ariaLabel}
          onPointerMove={(e) => onMove(e.clientX)}
          onPointerDown={(e) => onMove(e.clientX)}
          onPointerLeave={() => setHover(null)}
          className="touch-pan-y"
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={padL + w} y1={y(t)} y2={y(t)} stroke="var(--color-line)" strokeWidth="1" />
              <text x={padL - 6} y={y(t) + 3.5} textAnchor="end" className="num fill-ink-3 text-[10.5px]">
                {format(t)}
              </text>
            </g>
          ))}
          {baseline != null && baseline > lo && baseline < hi ? (
            <line x1={padL} x2={padL + w} y1={y(baseline)} y2={y(baseline)} stroke="var(--color-line-strong)" strokeWidth="1.25" />
          ) : null}
          {timeTicks.map((t) => (
            <text key={t.i} x={x(t.i)} y={height - 6} textAnchor="middle" className="fill-ink-3 text-[10.5px]">
              {t.label}
            </text>
          ))}
          {series.map((s) => (
            <path
              key={s.key}
              d={path(s)}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              strokeDasharray={s.dashed ? "5 4" : undefined}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {series.length > 1
            ? ends.map((e) => (
                <text key={e.s.key} x={padL + w + 8} y={e.y + 3.5} className="fill-ink-2 text-[11px]">
                  {e.s.label} <tspan className="num fill-ink">{format(e.v)}</tspan>
                </text>
              ))
            : null}
          {hover != null ? (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + h} stroke="var(--color-ink-3)" strokeWidth="1" />
              {series.map((s) => {
                const v = s.points[hover]?.value;
                return v == null ? null : <circle key={s.key} cx={x(hover)} cy={y(v)} r="4" fill={s.color} stroke="var(--color-panel)" strokeWidth="2" />;
              })}
            </g>
          ) : null}
        </svg>
      ) : null}
      {hover != null && width > 0 ? (
        <div
          className="pointer-events-none absolute top-1 z-10 rounded border border-line-strong bg-raised px-2.5 py-1.5 text-xs shadow-lg"
          style={x(hover) > width / 2 ? { right: width - x(hover) + 10 } : { left: x(hover) + 10 }}
        >
          <div className="mb-0.5 text-ink-3">{formatDate(dates[hover], { weekday: true })}</div>
          {series.map((s) => (
            <div key={s.key} className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-1.5 text-ink-2">
                <span className="inline-block h-0.5 w-3" style={{ background: s.color }} />
                {s.label}
              </span>
              <span className="num text-ink">{s.points[hover]?.value == null ? "—" : format(s.points[hover]!.value!)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function niceTicks(lo: number, hi: number, count: number): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(Math.round(t * 1e6) / 1e6);
  return out;
}

/**
 * Where to label the time axis: the first session of each month (labelled with the month), or of each year when the
 * dates span more than about 18 months, thinned to at most `max` labels.
 */
function dateTicks(dates: string[], max: number): Array<{ i: number; label: string }> {
  if (dates.length < 2) return [];
  const span = (Date.parse(dates.at(-1)!) - Date.parse(dates[0]!)) / 86_400_000;
  const years = span > 550;
  const key = (d: string) => (years ? d.slice(0, 4) : d.slice(0, 7));
  const idx: number[] = [];
  for (let i = 1; i < dates.length; i++) if (key(dates[i]!) !== key(dates[i - 1]!)) idx.push(i);
  const every = Math.ceil(idx.length / max) || 1;
  return idx
    .filter((_, k) => k % every === 0)
    .map((i) => ({ i, label: years ? dates[i]!.slice(0, 4) : formatDate(dates[i], { year: false }).replace(/^\d+ /, "") }));
}
