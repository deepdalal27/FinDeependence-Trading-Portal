"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { Recommendation } from "@fd/quant";
import type { ScanTuple } from "@/lib/server/queries";
import { CAP_LABEL, REC_LABEL, TONE_TEXT, int, pct, price, score, toneOf } from "@/lib/format";
import { Rec } from "./Rec";

const PAGE = 50;
type Col = "symbol" | "close" | "swing" | "positional" | "technical" | "momentum" | "r3m" | "rel3m" | "rvol";
const IDX: Record<Col, number> = { symbol: 0, close: 4, swing: 5, positional: 6, technical: 7, momentum: 8, r3m: 13, rel3m: 14, rvol: 15 };
const CALLS: Recommendation[] = ["STRONG_BUY", "BUY", "HOLD", "REDUCE", "SELL", "AVOID", "INSUFFICIENT_DATA"];
const RISK = ["LOW", "MODERATE", "HIGH", "EXTREME"];

function CallCell({ rec, value }: { rec: Recommendation | null; value: number | null }) {
  if (!rec) return <span className="text-ink-3">—</span>;
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
      <Rec rec={rec} plain /> <span className="num text-xs text-ink-3">{score(value)}</span>
    </span>
  );
}

/** The whole scored universe: search, filter and sort in the browser. */
export function Scanner({ rows }: { rows: ScanTuple[] }) {
  const [q, setQ] = useState("");
  const [sector, setSector] = useState("ALL");
  const [cap, setCap] = useState("ALL");
  const [swing, setSwing] = useState("ALL");
  const [positional, setPositional] = useState("ALL");
  const [risk, setRisk] = useState("ALL");
  const [hideBlocked, setHideBlocked] = useState(false);
  const [sort, setSort] = useState<{ col: Col; desc: boolean }>({ col: "swing", desc: true });
  const [shown, setShown] = useState(PAGE);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const sectors = useMemo(() => [...new Set(rows.map((r) => r[2]).filter((s): s is string => !!s))].sort(), [rows]);
  const list = useMemo(() => {
    const needle = q.trim().toUpperCase();
    const out = rows.filter(
      (r) =>
        (!needle || r[0].includes(needle) || (r[1] ?? "").toUpperCase().includes(needle)) &&
        (sector === "ALL" || r[2] === sector) &&
        (cap === "ALL" || r[3] === cap) &&
        (swing === "ALL" || r[11] === swing) &&
        (positional === "ALL" || r[12] === positional) &&
        (risk === "ALL" || r[9] === risk) &&
        (!hideBlocked || r[10] === 0),
    );
    const i = IDX[sort.col];
    const dir = sort.desc ? -1 : 1;
    return out.sort((a, b) => {
      const x = a[i];
      const y = b[i];
      if (x == null && y == null) return a[0].localeCompare(b[0]);
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "string" ? String(x).localeCompare(String(y)) : (x as number) - (y as number)) * dir || a[0].localeCompare(b[0]);
    });
  }, [rows, q, sector, cap, swing, positional, risk, hideBlocked, sort]);

  const set = <T,>(f: (v: T) => void) => (v: T) => {
    f(v);
    setShown(PAGE);
  };
  const active = [sector, cap, swing, positional, risk].filter((v) => v !== "ALL").length + (hideBlocked ? 1 : 0);
  const clear = () => {
    setQ("");
    setSector("ALL");
    setCap("ALL");
    setSwing("ALL");
    setPositional("ALL");
    setRisk("ALL");
    setHideBlocked(false);
    setShown(PAGE);
  };
  const head = (col: Col, label: string, right = true) => (
    <th scope="col" className={`px-2.5 py-2.5 font-normal whitespace-nowrap ${right ? "text-right" : "text-left"}`} aria-sort={sort.col === col ? (sort.desc ? "descending" : "ascending") : "none"}>
      <button
        type="button"
        onClick={() => set(setSort)({ col, desc: sort.col === col ? !sort.desc : col !== "symbol" })}
        className={`inline-flex items-center gap-1 transition-colors hover:text-ink ${sort.col === col ? "font-medium text-gold" : ""}`}
      >
        {label}
        <span aria-hidden="true" className="text-2xs">{sort.col === col ? (sort.desc ? "▼" : "▲") : ""}</span>
      </button>
    </th>
  );
  const select = (label: string, value: string, onChange: (v: string) => void, options: Array<[string, string]>) => (
    <label className={`${filtersOpen ? "flex" : "hidden"} flex-col gap-1 text-xs text-ink-3 sm:flex`}>
      {label}
      <select value={value} onChange={(e) => set(onChange)(e.target.value)} className="field h-9 min-h-0 py-1 pl-2.5 text-sm">
        <option value="ALL">All</option>
        {options.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="space-y-3">
      <div id="scanner-filters" className="panel grid grid-cols-2 gap-3 p-3.5 sm:grid-cols-3 sm:p-4 lg:grid-cols-[minmax(180px,1.4fr)_repeat(5,minmax(0,1fr))_auto] lg:items-end">
        <label className="col-span-2 flex flex-col gap-1 text-xs text-ink-3 sm:col-span-3 lg:col-span-1">
          Search
          <input
            type="search"
            value={q}
            onChange={(e) => set(setQ)(e.target.value)}
            placeholder="Symbol or company"
            className="field h-9 min-h-0 py-1 text-sm"
          />
        </label>
        <button
          type="button"
          aria-expanded={filtersOpen}
          aria-controls="scanner-filters"
          onClick={() => setFiltersOpen((o) => !o)}
          className="col-span-2 flex h-9 items-center justify-between rounded-lg border border-line-strong px-3 text-sm text-ink-2 sm:hidden"
        >
          <span>
            Filters{active ? <span className="num ml-1.5 text-gold">{active} on</span> : null}
          </span>
          <span aria-hidden="true" className="text-xs text-ink-3">{filtersOpen ? "▲" : "▼"}</span>
        </button>
        {select("Sector", sector, setSector, sectors.map((s) => [s, s]))}
        {select("Company size", cap, setCap, ["LARGE", "MID", "SMALL", "MICRO", "UNKNOWN"].map((c) => [c, CAP_LABEL[c]!]))}
        {select("Swing call", swing, setSwing, CALLS.map((c) => [c, REC_LABEL[c]]))}
        {select("Positional call", positional, setPositional, CALLS.map((c) => [c, REC_LABEL[c]]))}
        {select("Risk", risk, setRisk, RISK.map((r) => [r, r.charAt(0) + r.slice(1).toLowerCase()]))}
        <label className={`${filtersOpen ? "flex" : "hidden"} col-span-2 items-center gap-2 text-sm text-ink-2 sm:col-span-1 sm:flex lg:pb-1.5`}>
          <input type="checkbox" checked={hideBlocked} onChange={(e) => set(setHideBlocked)(e.target.checked)} className="accent-[var(--color-gold)]" />
          Hide blocked stocks
        </label>
      </div>

      <div className="panel">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
          <p className="text-sm text-ink-2">
            <span className="num text-ink">{int(list.length)}</span> of {int(rows.length)} stocks
            {active || q ? (
              <button type="button" onClick={clear} className="link ml-3 text-xs">
                Clear filters
              </button>
            ) : null}
          </p>
          <label className="flex items-center gap-2 text-xs text-ink-3 lg:hidden">
            Sort
            <select
              value={`${sort.col}:${sort.desc ? "d" : "a"}`}
              onChange={(e) => {
                const [col, d] = e.target.value.split(":");
                set(setSort)({ col: col as Col, desc: d === "d" });
              }}
              className="field h-9 min-h-0 w-auto py-1 pl-2.5 text-sm"
            >
              <option value="swing:d">Swing score</option>
              <option value="positional:d">Positional score</option>
              <option value="momentum:d">Momentum</option>
              <option value="r3m:d">3-month return</option>
              <option value="rel3m:d">3 months against Nifty</option>
              <option value="rvol:d">Volume against usual</option>
              <option value="symbol:a">Symbol</option>
            </select>
          </label>
        </div>

        {/* Phone: a compact list. */}
        <ul className="lg:hidden">
          {list.slice(0, shown).map((r) => (
            <li key={r[0]} className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 first:border-t-0">
              <div className="min-w-0">
                <div className="flex items-baseline gap-2">
                  <Link href={`/stock/${encodeURIComponent(r[0])}`} className="font-display text-[16px] font-semibold tracking-tight text-ink">
                    {r[0]}
                  </Link>
                  <span className="truncate text-xs text-ink-3">{r[1]?.replace(/ Limited$| Ltd\.?$/i, "")}</span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                  <span className="text-ink-3">
                    Swing <CallCell rec={r[11]} value={r[5]} />
                  </span>
                  <span className="text-ink-3">
                    Positional <CallCell rec={r[12]} value={r[6]} />
                  </span>
                  {r[10] ? <span className="text-warn">blocked</span> : null}
                  {!r[16] ? <span className="text-down">stale</span> : null}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="num text-sm text-ink">{price(r[4])}</div>
                <div className={`num text-xs ${TONE_TEXT[toneOf(r[13])]}`}>{pct(r[13], 1)} in 3m</div>
              </div>
            </li>
          ))}
        </ul>

        {/* Desktop: the full table. */}
        <div className="hidden overflow-x-auto lg:block">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-panel text-xs text-ink-3">
              <tr className="border-b border-line">
                {head("symbol", "Stock", false)}
                <th scope="col" className="px-2.5 py-2.5 text-left font-normal">Sector</th>
                {head("close", "Close")}
                {head("swing", "Swing")}
                {head("positional", "Positional")}
                {head("technical", "Technical")}
                {head("momentum", "Momentum")}
                {head("r3m", "3 months")}
                {head("rel3m", "vs Nifty 50")}
                {head("rvol", "Volume vs usual")}
                <th scope="col" className="px-2.5 py-2.5 text-left font-normal">Risk</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, shown).map((r) => (
                <tr key={r[0]} className="border-t border-line transition-colors hover:bg-raised/45">
                  <td className="px-2.5 py-2 pl-5">
                    <Link href={`/stock/${encodeURIComponent(r[0])}`} className="font-display font-semibold tracking-tight text-ink hover:text-gold">
                      {r[0]}
                    </Link>
                    {!r[16] ? <span className="ml-2 text-2xs text-down">stale</span> : null}
                    <span className="block max-w-[15rem] truncate text-xs text-ink-3" title={r[1] ?? undefined}>
                      {r[1]?.replace(/ Limited$| Ltd\.?$/i, "")}
                    </span>
                  </td>
                  <td className="px-2.5 py-2 text-xs text-ink-3">
                    <span className="block max-w-[11rem] truncate" title={r[2] ?? undefined}>
                      {r[2] ?? "—"}
                    </span>
                    <span className="block text-2xs">{CAP_LABEL[r[3] ?? "UNKNOWN"]}</span>
                  </td>
                  <td className="num px-2.5 py-2 text-right text-ink">{price(r[4])}</td>
                  <td className="px-2.5 py-2 text-right"><CallCell rec={r[11]} value={r[5]} /></td>
                  <td className="px-2.5 py-2 text-right"><CallCell rec={r[12]} value={r[6]} /></td>
                  <td className="num px-2.5 py-2 text-right text-ink-2">{score(r[7])}</td>
                  <td className="num px-2.5 py-2 text-right text-ink-2">{score(r[8])}</td>
                  <td className={`num px-2.5 py-2 text-right ${TONE_TEXT[toneOf(r[13])]}`}>{pct(r[13], 1)}</td>
                  <td className={`num px-2.5 py-2 text-right ${TONE_TEXT[toneOf(r[14])]}`}>{pct(r[14], 1)}</td>
                  <td className="num px-2.5 py-2 text-right text-ink-2">{r[15] == null ? "—" : `${r[15].toFixed(2)}×`}</td>
                  <td className="px-2.5 py-2 pr-5 text-xs text-ink-3">
                    {r[9] ? r[9].charAt(0) + r[9].slice(1).toLowerCase() : "—"}
                    {r[10] ? <span className="ml-1 text-warn">blocked</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {list.length > shown ? (
          <div className="border-t border-line px-4 py-3 sm:px-5">
            <button type="button" onClick={() => setShown((n) => n + PAGE)} className="btn btn-quiet">
              Show {Math.min(PAGE, list.length - shown)} more of {int(list.length - shown)}
            </button>
          </div>
        ) : null}
        {!list.length ? <p className="px-4 py-8 text-sm text-ink-3 sm:px-5">No stock matches these filters. Clear one or two of them to see more.</p> : null}
      </div>
    </div>
  );
}
