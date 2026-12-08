import Link from "next/link";
import type { IdeaRow, SignalChange, UnusualVolume } from "@/lib/server/queries";
import { HORIZON_LABEL, REC_LABEL, REC_TONE, TONE_TEXT, formatDate, pct, price, ratio, score, toneOf } from "@/lib/format";
import { PriceLadder } from "./PriceLadder";
import { Rec } from "./Rec";

export const stockHref = (symbol: string) => `/stock/${encodeURIComponent(symbol)}` as const;

const ENTRY_LABEL: Record<string, string> = { PULLBACK: "Pullback entry", BREAKOUT: "Breakout entry", HOLDING: "For holders" };

/** Key swatches matching the price ladder's marks, so the numbers below it read without colour on the text. */
export function Swatch({ kind }: { kind: "stop" | "entry" | "target" | "close" }) {
  if (kind === "entry") return <span aria-hidden="true" className="inline-block h-2 w-2.5 rounded-[2px] border border-gold bg-gold-soft" />;
  if (kind === "close") return <span aria-hidden="true" className="inline-block h-2 w-2 rotate-45 bg-ink" />;
  return <span aria-hidden="true" className={`inline-block h-2.5 w-0.5 ${kind === "stop" ? "bg-down" : "bg-up"}`} />;
}

export function SymbolLink({ symbol, name, className = "" }: { symbol: string; name?: string | null; className?: string }) {
  return (
    <span className={`flex min-w-0 items-baseline gap-2 ${className}`}>
      <Link href={stockHref(symbol)} className="font-cond text-[16px] font-semibold text-ink hover:text-gold">
        {symbol}
      </Link>
      {name ? <span className="truncate text-xs text-ink-3">{name.replace(/ Limited$| Ltd\.?$/i, "")}</span> : null}
    </span>
  );
}

/** One trade idea: the call, how confident the model is, and the plan drawn to scale with its numbers. */
export function IdeaItem({ idea, showHorizon = false }: { idea: IdeaRow; showHorizon?: boolean }) {
  const entry =
    idea.entryLow != null && idea.entryHigh != null && Math.abs(idea.entryHigh - idea.entryLow) > 0.005
      ? `${price(idea.entryLow)}–${price(idea.entryHigh).replace("₹", "")}`
      : price(idea.entry ?? idea.entryLow);
  return (
    <li className="border-t border-line px-4 py-3 first:border-t-0">
      <div className="flex items-baseline justify-between gap-3">
        <SymbolLink symbol={idea.symbol} name={idea.name} />
        <Rec rec={idea.recommendation} className="text-sm" />
      </div>
      <div className="mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-ink-3">
        {showHorizon ? <span className="text-ink-2">{HORIZON_LABEL[idea.horizon]}</span> : null}
        <span>
          Confidence <span className="num text-ink-2">{score(idea.confidence)}</span>
        </span>
        <span>
          Score <span className="num text-ink-2">{score(idea.composite)}</span>
        </span>
        {idea.entryType ? <span>{ENTRY_LABEL[idea.entryType] ?? idea.entryType}</span> : null}
        <span>Since {formatDate(idea.since, { year: false })}</span>
      </div>
      <PriceLadder
        className="mt-2"
        levels={{ stop: idea.stop, entryLow: idea.entryLow, entryHigh: idea.entryHigh, close: idea.close, target1: idea.target1, target2: idea.target2 }}
      />
      <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-[0.8fr_1.5fr_1.15fr_1.15fr]">
        <div>
          <dt className="flex items-center gap-1.5 text-ink-3"><Swatch kind="stop" />Stop</dt>
          <dd className="num text-ink">{price(idea.stop)}</dd>
        </div>
        <div>
          <dt className="flex items-center gap-1.5 text-ink-3"><Swatch kind="entry" />Entry</dt>
          <dd className="num text-ink">{entry}</dd>
        </div>
        <div>
          <dt className="flex items-center gap-1.5 text-ink-3"><Swatch kind="target" />Target 1</dt>
          <dd className="num text-ink">
            {price(idea.target1)} <span className="text-ink-3">{ratio(idea.rewardRisk1)}</span>
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-1.5 text-ink-3"><Swatch kind="target" />Target 2</dt>
          <dd className="num text-ink">
            {price(idea.target2)} <span className="text-ink-3">{ratio(idea.rewardRisk2)}</span>
          </dd>
        </div>
      </dl>
    </li>
  );
}

/** A change of recommendation: from, to, and the composite score's move. */
export function ChangeItem({ c }: { c: SignalChange }) {
  return (
    <li className="border-t border-line px-4 py-2.5 first:border-t-0">
      <div className="flex items-baseline justify-between gap-3">
        <SymbolLink symbol={c.symbol} name={c.name} />
        <span className="shrink-0 text-2xs text-ink-3">{HORIZON_LABEL[c.horizon]}</span>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm">
        {c.previous ? <span className={`${TONE_TEXT[REC_TONE[c.previous]]} opacity-80`}>{REC_LABEL[c.previous]}</span> : null}
        <span className="text-ink-3" aria-label="to">
          →
        </span>
        <Rec rec={c.recommendation} />
        <span className="num ml-auto text-xs text-ink-3">
          {score(c.previousComposite)} → <span className="text-ink-2">{score(c.composite)}</span>
        </span>
      </div>
    </li>
  );
}

export function UnusualItem({ u }: { u: UnusualVolume }) {
  const change = u.close != null && u.prevClose ? (u.close / u.prevClose - 1) * 100 : null;
  const tone = toneOf(change);
  return (
    <li className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 first:border-t-0">
      <div className="min-w-0">
        <SymbolLink symbol={u.symbol} name={u.name} />
        <div className="mt-0.5 flex gap-3 text-xs text-ink-3">
          {u.swing ? (
            <span>
              Swing <span className={TONE_TEXT[REC_TONE[u.swing]]}>{REC_LABEL[u.swing]}</span>
            </span>
          ) : null}
          {u.sector ? <span className="truncate">{u.sector}</span> : null}
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div className="num text-[15px] text-ink">{u.rvol.toFixed(1)}×</div>
        <div className={`num text-xs ${TONE_TEXT[tone]}`}>
          {change == null ? "—" : `${change > 0 ? "▲" : change < 0 ? "▼" : ""} ${pct(change)}`}
        </div>
      </div>
    </li>
  );
}
