"use client";

import { useMemo, useState } from "react";
import type { Horizon } from "@fd/quant";
import type { IdeaRow } from "@/lib/server/queries";
import { CAP_LABEL, HORIZON_LABEL, HORIZON_SPAN, int } from "@/lib/format";
import type { Verdict } from "@/lib/verdict";
import { LiveFeed } from "./live";
import { IdeaItem } from "./signals";
import { CautionIcon } from "./icons";

type Kind = "BUY" | "EXIT";
type Sort = "confidence" | "score" | "reward";

const PAGE = 30;

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="seg">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={`rounded-[7px] px-3 py-1.5 text-sm transition-colors ${value === v ? "bg-raised font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)]" : "text-ink-3 hover:text-ink"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export const selectClass = "field h-9 min-h-0 w-auto py-1 pr-8 pl-2.5 text-sm";

/** Every current call of one kind, filtered and sorted in the browser (the list arrives once with the page). */
export function IdeasBrowser({
  rows,
  verdicts,
  exitShown,
}: {
  rows: IdeaRow[];
  verdicts: Record<string, Verdict>;
  exitShown: Record<string, { shown: number; total: number }>;
}) {
  const [horizon, setHorizon] = useState<Horizon>("SWING");
  const [kind, setKind] = useState<Kind>("BUY");
  const [entry, setEntry] = useState<"ALL" | "PULLBACK" | "BREAKOUT">("ALL");
  const [cap, setCap] = useState("ALL");
  const [sort, setSort] = useState<Sort>("confidence");
  const [shown, setShown] = useState(PAGE);

  const list = useMemo(() => {
    const out = rows.filter(
      (r) =>
        r.horizon === horizon &&
        (kind === "BUY" ? r.recommendation === "STRONG_BUY" || r.recommendation === "BUY" : r.recommendation === "SELL" || r.recommendation === "REDUCE") &&
        (kind === "EXIT" || entry === "ALL" || r.entryType === entry) &&
        (cap === "ALL" || r.capCategory === cap),
    );
    const key = (r: IdeaRow) => (sort === "confidence" ? (r.confidence ?? -1) : sort === "score" ? (r.composite ?? -1) : (r.rewardRisk2 ?? -1));
    return out.sort((a, b) => key(b) - key(a) || a.symbol.localeCompare(b.symbol));
  }, [rows, horizon, kind, entry, cap, sort]);

  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setShown(PAGE);
  };
  const ex = exitShown[horizon];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Seg label="Holding period" value={horizon} onChange={reset(setHorizon)} options={[["SWING", "Swing"], ["POSITIONAL", "Positional"]]} />
        <Seg label="Calls" value={kind} onChange={reset(setKind)} options={[["BUY", "Buys"], ["EXIT", "Sell or reduce"]]} />
        {kind === "BUY" ? (
          <Seg label="Entry" value={entry} onChange={reset(setEntry)} options={[["ALL", "Any entry"], ["PULLBACK", "Pullback"], ["BREAKOUT", "Breakout"]]} />
        ) : null}
        <div className="flex flex-wrap items-center gap-3 lg:ml-auto">
        <label className="inline-flex items-center gap-2 text-sm text-ink-3">
          Company size
          <select value={cap} onChange={(e) => reset(setCap)(e.target.value)} className={selectClass}>
            <option value="ALL">All</option>
            {["LARGE", "MID", "SMALL", "MICRO", "UNKNOWN"].map((c) => (
              <option key={c} value={c}>
                {CAP_LABEL[c]}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-flex items-center gap-2 text-sm text-ink-3">
          Sort by
          <select value={sort} onChange={(e) => reset(setSort)(e.target.value as Sort)} className={selectClass}>
            <option value="confidence">Confidence</option>
            <option value="score">Score</option>
            {kind === "BUY" ? <option value="reward">Reward to second target</option> : null}
          </select>
        </label>
        </div>
      </div>

      <div className="panel">
        <div className="border-b border-line px-4 py-3.5 sm:px-5">
          <h2 className="flex flex-wrap items-baseline gap-x-2 text-[17px] text-ink">
            {HORIZON_LABEL[horizon]} {kind === "BUY" ? "buys" : "sells and reduces"} <span className="font-sans text-sm font-normal text-ink-3">{HORIZON_SPAN[horizon]}</span>
            <span className="num rounded-full bg-raised px-2 text-xs leading-5 font-medium text-ink-2">{int(list.length)}</span>
          </h2>
          {verdicts[horizon] ? (
            <p className={`mt-1 flex gap-1.5 text-xs ${verdicts[horizon].kind === "POSITIVE" ? "text-ink-3" : "text-warn"}`}>
              {verdicts[horizon].kind === "POSITIVE" ? null : <CautionIcon />}
              <span>{verdicts[horizon].text}</span>
            </p>
          ) : null}
          {kind === "EXIT" ? (
            <p className="mt-1 text-xs text-ink-3">
              For holders: long only, no short selling. A reduce keeps the holder&apos;s stop; a sell has no plan.
              {ex && ex.total > ex.shown ? ` Showing the ${int(ex.shown)} most confident of ${int(ex.total)}.` : ""}
            </p>
          ) : null}
        </div>
        {/* live prices for the first page of ideas only: each stock is one call to NSE's feed a minute */}
        <LiveFeed symbols={list.slice(0, PAGE).map((r) => r.symbol)} />
        {list.length ? (
          <ul className="grid xl:grid-cols-2 xl:[&>li:nth-child(2)]:border-t-0 xl:[&>li:nth-child(odd)]:border-r">
            {list.slice(0, shown).map((r) => (
              <IdeaItem key={`${r.horizon}-${r.symbol}`} idea={r} />
            ))}
          </ul>
        ) : (
          <p className="px-4 py-8 text-sm text-ink-3 sm:px-5">No calls match these filters. Try another company size or entry type.</p>
        )}
        {list.length > shown ? (
          <div className="border-t border-line px-4 py-3 sm:px-5">
            <button type="button" onClick={() => setShown((n) => n + PAGE)} className="btn btn-quiet">
              Show {Math.min(PAGE, list.length - shown)} more of {int(list.length - shown)}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
