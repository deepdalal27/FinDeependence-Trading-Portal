import Link from "next/link";
import type { IdeaRow, SignalChange, UnusualVolume } from "@/lib/server/queries";
import { HORIZON_LABEL, REC_LABEL, REC_TONE, TONE_TEXT, formatDate, pct, price, score, toneOf } from "@/lib/format";
import { LivePlanLine } from "./live";
import { PriceLadder } from "./PriceLadder";
import { Rec } from "./Rec";
import { Term } from "./Term";

export const stockHref = (symbol: string) => `/stock/${encodeURIComponent(symbol)}` as const;

export const ENTRY_LABEL: Record<string, string> = { PULLBACK: "Pullback entry", BREAKOUT: "Breakout entry", HOLDING: "For holders" };
const ENTRY_TERM = { PULLBACK: "pullback", BREAKOUT: "breakout", HOLDING: "forHolders" } as const;

/** Key swatches matching the price ladder's marks, so the numbers below it read without colour on the text. */
export function Swatch({ kind }: { kind: "stop" | "entry" | "target" | "close" }) {
  if (kind === "entry") return <span aria-hidden="true" className="inline-block h-2 w-2.5 rounded-[2px] border border-gold bg-gold-soft" />;
  if (kind === "close") return <span aria-hidden="true" className="inline-block h-2 w-2 rotate-45 bg-ink" />;
  return <span aria-hidden="true" className={`inline-block h-2.5 w-0.5 rounded-full ${kind === "stop" ? "bg-down" : "bg-up"}`} />;
}

const shortName = (name: string | null | undefined) => (name ?? "").replace(/ Limited$| Ltd\.?$/i, "");

export function SymbolLink({ symbol, name, className = "" }: { symbol: string; name?: string | null; className?: string }) {
  return (
    <span className={`flex min-w-0 items-baseline gap-2 ${className}`}>
      <Link href={stockHref(symbol)} className="font-display text-[16px] font-semibold tracking-tight text-ink transition-colors hover:text-gold">
        {symbol}
      </Link>
      {name ? <span className="truncate text-xs text-ink-3">{shortName(name)}</span> : null}
    </span>
  );
}

/** Percentage distance from the entry, signed: how far the stop and the targets are, in the unit everyone reads. */
export const away = (level: number | null, from: number | null) => (level == null || from == null || from <= 0 ? null : (level / from - 1) * 100);

/** One trade idea: the call, how sure the evidence is, and the plan drawn to scale with its numbers. */
export function IdeaItem({ idea, showHorizon = false }: { idea: IdeaRow; showHorizon?: boolean }) {
  const ranged = idea.entryLow != null && idea.entryHigh != null && Math.abs(idea.entryHigh - idea.entryLow) > 0.005;
  const entry = ranged ? `${price(idea.entryLow)}–${price(idea.entryHigh).replace("₹", "")}` : price(idea.entry ?? idea.entryLow);
  const from = idea.entry ?? (idea.entryLow != null && idea.entryHigh != null ? (idea.entryLow + idea.entryHigh) / 2 : idea.close);
  const term = idea.entryType ? ENTRY_TERM[idea.entryType as keyof typeof ENTRY_TERM] : undefined;
  return (
    <li className="@container border-t border-line px-4 py-3.5 first:border-t-0 sm:px-5">
      <div className="flex items-start justify-between gap-3">
        <SymbolLink symbol={idea.symbol} name={idea.name} />
        <Rec rec={idea.recommendation} />
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-ink-3">
        {showHorizon ? <span className="text-ink-2">{HORIZON_LABEL[idea.horizon]}</span> : null}
        <span>
          <Term k="confidence" /> <span className="num text-ink">{score(idea.confidence)}</span>
        </span>
        <span>
          <Term k="score" /> <span className="num text-ink">{score(idea.composite)}</span>
        </span>
        {idea.entryType ? term ? <Term k={term}>{ENTRY_LABEL[idea.entryType] ?? idea.entryType}</Term> : <span>{idea.entryType}</span> : null}
        <span>Since {formatDate(idea.since, { year: false })}</span>
      </div>
      <PriceLadder
        className="mt-3"
        levels={{ stop: idea.stop, entryLow: idea.entryLow, entryHigh: idea.entryHigh, close: idea.close, target1: idea.target1, target2: idea.target2 }}
      />
      <LivePlanLine
        symbol={idea.symbol}
        session={idea.date}
        levels={{ stop: idea.stop, entryLow: idea.entryLow, entryHigh: idea.entryHigh, target1: idea.target1, target2: idea.target2 }}
      />
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-xs @lg:grid-cols-[0.85fr_1.45fr_1.1fr_1.1fr]">
        <Level kind="stop" label="Stop" value={price(idea.stop)} note={pct(away(idea.stop, from), 1)} noteTone="down" />
        <Level kind="entry" label="Entry" value={entry} note={idea.close != null ? `last ${price(idea.close)}` : undefined} />
        <Level kind="target" label="Target 1" value={price(idea.target1)} note={rr(away(idea.target1, from), idea.rewardRisk1)} noteTone="up" />
        <Level kind="target" label="Target 2" value={price(idea.target2)} note={rr(away(idea.target2, from), idea.rewardRisk2)} noteTone="up" />
      </dl>
    </li>
  );
}

export const rr = (pctAway: number | null, r: number | null) => {
  const p = pct(pctAway, 1);
  return r == null || !Number.isFinite(r) ? p : `${p}, ${r.toFixed(1)}R`;
};

function Level({ kind, label, value, note, noteTone }: { kind: "stop" | "entry" | "target"; label: string; value: string; note?: string; noteTone?: "up" | "down" }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-ink-3">
        <Swatch kind={kind} />
        {label}
      </dt>
      <dd className="num mt-0.5 text-[13.5px] font-medium text-ink">{value}</dd>
      {note ? <dd className={`num text-2xs ${noteTone === "up" ? "text-up" : noteTone === "down" ? "text-down" : "text-ink-3"}`}>{note}</dd> : null}
    </div>
  );
}

/** A change of recommendation: from, to, and the score's move. */
export function ChangeItem({ c }: { c: SignalChange }) {
  return (
    <li className="border-t border-line px-4 py-3 first:border-t-0 sm:px-5">
      <div className="flex items-baseline justify-between gap-3">
        <SymbolLink symbol={c.symbol} name={c.name} />
        <span className="shrink-0 text-2xs text-ink-3">{HORIZON_LABEL[c.horizon]}</span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {c.previous ? <span className={`${TONE_TEXT[REC_TONE[c.previous]]} text-xs opacity-85`}>{REC_LABEL[c.previous]}</span> : null}
        <svg width="14" height="14" viewBox="0 0 20 20" aria-label="to" role="img" className="text-ink-3">
          <path d="M4 10h11.5M11 5.5 15.5 10 11 14.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <Rec rec={c.recommendation} />
        <span className="num ml-auto text-xs text-ink-3">
          score {score(c.previousComposite)} → <span className="text-ink">{score(c.composite)}</span>
        </span>
      </div>
    </li>
  );
}

export function UnusualItem({ u }: { u: UnusualVolume }) {
  const change = u.close != null && u.prevClose ? (u.close / u.prevClose - 1) * 100 : null;
  const tone = toneOf(change);
  return (
    <li className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 first:border-t-0 sm:px-5">
      <div className="min-w-0">
        <SymbolLink symbol={u.symbol} name={u.name} />
        <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-ink-3">
          {u.swing ? (
            <span className="shrink-0">
              Swing <Rec rec={u.swing} plain className="ml-0.5" />
            </span>
          ) : null}
          {u.sector ? <span className="truncate">{u.sector}</span> : null}
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div className="figure text-[17px] leading-6 font-semibold text-ink">
          {u.rvol.toFixed(1)}
          <span className="text-sm text-ink-3">×</span>
        </div>
        <div className={`num text-xs ${TONE_TEXT[tone]}`}>{change == null ? "—" : `${change > 0 ? "▲" : change < 0 ? "▼" : ""} ${pct(change)}`}</div>
      </div>
    </li>
  );
}
