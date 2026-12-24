import type { ReactNode } from "react";
import type { Horizon, StockScore, TradePlan } from "@fd/quant";
import { COMPONENT_LABELS } from "@fd/quant";
import type { CorporateActionRow, LogRow, NewsItem, OutcomeRow, RegimeNow, StockSignalRow } from "@/lib/server/queries";
import { HORIZON_LABEL, HORIZON_SPAN, REGIME_LABEL, REGIME_TONE, TONE_TEXT, formatCrore, formatDate, formatIstTime, pct, price, score, toneOf, type Tone } from "@/lib/format";
import type { TermKey } from "@/lib/glossary";
import type { Verdict } from "@/lib/verdict";
import { CautionIcon, NavIcon } from "./icons";
import { Meter } from "./Panel";
import { PriceLadder } from "./PriceLadder";
import { Rec } from "./Rec";
import { Swatch, away, rr } from "./signals";
import { Info, Term } from "./Term";

type ComponentKey = keyof typeof COMPONENT_LABELS;
const COMPONENT_ORDER: ComponentKey[] = ["trend", "momentum", "volume", "priceAction", "relativeStrength", "regime", "fundamentalQuality", "valuation"];
const HORIZONS: Horizon[] = ["SWING", "POSITIONAL", "INVESTMENT"];

/** A reading's direction as a shape, so it never rests on colour alone: ▲ for, ▼ against, a bar for neutral, a dashed ring for no data. */
export function ToneMark({ tone, className = "" }: { tone: Tone; className?: string }) {
  const p = { width: 9, height: 9, viewBox: "0 0 10 10", "aria-hidden": true, className: `shrink-0 ${TONE_TEXT[tone]} ${className}` } as const;
  if (tone === "up") return <svg {...p}><path d="M5 1.2 9.4 8.8H.6z" fill="currentColor" /></svg>;
  if (tone === "down" || tone === "warn") return <svg {...p}><path d="M5 8.8 9.4 1.2H.6z" fill="currentColor" /></svg>;
  if (tone === "hold") return <svg {...p}><rect x="0.8" y="3.9" width="8.4" height="2.2" rx="1.1" fill="currentColor" /></svg>;
  return <svg {...p}><circle cx="5" cy="5" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" /></svg>;
}

function Chevron({ className = "" }: { className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true" className={`shrink-0 ${className}`}>
      <path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 60 and over reads as supportive, 40 and under as weak: the same cut-offs the market readings use. */
const scoreTone = (v: number | null | undefined): "up" | "down" | "hold" | null => (v == null || !Number.isFinite(v) ? null : v >= 60 ? "up" : v <= 40 ? "down" : "hold");

/** A 0–100 score as a bar with its number; the tick in the middle is 50, neutral. */
export function ScoreBar({ value, label }: { value: number | null; label: string }) {
  const v = value == null || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, value));
  const tone = scoreTone(v);
  const fill = tone === "up" ? "bg-up" : tone === "down" ? "bg-down" : "bg-hold";
  return (
    <div className="flex items-center gap-2.5">
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={v ?? undefined}
        aria-valuetext={v == null ? "not available" : `${Math.round(v)} of 100`}
        className="relative h-2 flex-1 overflow-hidden rounded-full bg-raised"
      >
        {v != null ? <span className={`absolute inset-y-0 left-0 rounded-full opacity-90 ${fill}`} style={{ width: `${v}%` }} /> : null}
        <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-panel" aria-hidden="true" />
      </span>
      <span className={`num w-8 text-right text-sm font-medium ${v == null ? "text-ink-3" : "text-ink"}`}>{score(v)}</span>
    </div>
  );
}

/** One holding period's call at a glance, for the column beside the chart; it leads to the full plan below. */
export function HorizonSummary({ row, verdict }: { row: StockSignalRow; verdict: Verdict | null }) {
  const s = row.detail;
  const warn = verdict != null && verdict.kind !== "POSITIVE" && row.recommendation !== "INSUFFICIENT_DATA";
  return (
    <a href={`#horizon-${row.horizon.toLowerCase()}`} className="group block border-t border-line px-4 py-3.5 transition-colors first:border-t-0 hover:bg-raised/40 sm:px-5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-display text-[16px] leading-5 font-semibold text-ink">{HORIZON_LABEL[row.horizon]}</div>
          <div className="text-xs text-ink-3">{HORIZON_SPAN[row.horizon]}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Rec rec={row.recommendation} />
          <NavIcon name="arrow" size={16} className="rotate-90 text-ink-3 transition-colors group-hover:text-gold" />
        </div>
      </div>
      <dl className="mt-2.5 grid grid-cols-3 gap-3">
        <SummaryStat label="Score" value={score(s.composite)} />
        <SummaryStat label="Confidence" value={score(s.confidence)} />
        <SummaryStat label="Since" value={formatDate(row.since, { year: false })} />
      </dl>
      {warn ? (
        <p className="mt-2 flex gap-1.5 text-2xs text-warn">
          <CautionIcon />
          {verdict.text}
        </p>
      ) : null}
    </a>
  );
}

function SummaryStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-ink-3">{label}</dt>
      <dd className="num text-sm text-ink">{value}</dd>
    </div>
  );
}

/** One line of evidence per subject, each opening its tab: the whole stock at a glance. */
export function StockFindings({
  score: sc,
  regime,
  actions,
  news,
  newsThrough,
  asOf,
  hasResults,
}: {
  score: StockScore | null;
  regime: RegimeNow | null;
  actions: readonly CorporateActionRow[];
  news: readonly NewsItem[];
  newsThrough: string | null;
  asOf: string;
  hasResults: boolean;
}) {
  const word = (v: number | null) => (v == null ? "Not assessed" : v >= 60 ? "Supportive" : v <= 40 ? "Weak" : "Mixed");
  const of100 = (v: number | null) => (v == null ? null : `${Math.round(v)} of 100`);
  const upcoming = actions.filter((a) => a.exDate > asOf)[0];
  const latest = upcoming ?? actions.at(-1);
  const adverse = sc?.filters.find((f) => f.code === "ADVERSE_EVENTS");
  const sector = sc?.components.regime.rules.find((r) => r.key === "sectorStrength");
  const cells: Array<{ href: string; title: string; head: string; tone: Tone; note: ReactNode }> = [
    {
      href: "#technicals", title: "Technicals", head: word(sc?.summary.technical ?? null), tone: scoreTone(sc?.summary.technical) ?? "muted",
      note: sc ? [of100(sc.summary.technical), sc.summary.momentum == null ? null : `momentum ${Math.round(sc.summary.momentum)}`].filter(Boolean).join(", ") || "needs more history" : "not scored yet",
    },
    {
      href: "#fundamentals", title: "Fundamentals", head: word(sc?.summary.fundamental ?? null), tone: scoreTone(sc?.summary.fundamental) ?? "muted",
      note: of100(sc?.summary.fundamental ?? null) ?? (hasResults ? "results stored, not enough to score" : "results not read yet"),
    },
    {
      href: "#actions", title: "Corporate actions", head: latest ? (upcoming ? "Upcoming" : formatDate(latest.exDate)) : "None stored", tone: "muted",
      note: latest ? `${upcoming ? `${formatDate(latest.exDate)}: ` : ""}${latest.purpose}` : "in the last five years",
    },
    {
      href: "#news", title: "News", tone: adverse?.status === "FAIL" ? "down" : adverse?.caution ? "warn" : "muted",
      head: adverse?.status === "FAIL" ? "Adverse reports" : adverse?.caution ? "One adverse report" : news.length ? `${news.length} headline${news.length === 1 ? "" : "s"}` : newsThrough ? "None found" : "Not loaded yet",
      note: news[0] ? news[0].title : newsThrough ? `read up to ${formatIstTime(newsThrough, true)}` : "from the next daily update",
    },
    {
      href: "/markets", title: "Market and sector", head: regime ? (REGIME_LABEL[regime.label] ?? regime.label) : "Not known", tone: regime ? (REGIME_TONE[regime.label] ?? "muted") : "muted",
      note: sector?.points != null ? sector.detail.replace(/[A-Z]{4,}$/, (w) => w.toLowerCase()) : "sector not ranked",
    },
  ];
  return (
    <nav aria-label="What the evidence says" className="panel grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-3 lg:grid-cols-5">
      {cells.map((c) => (
        <a key={c.title} href={c.href} className="group min-w-0 bg-panel px-4 py-3 transition-colors last:col-span-2 hover:bg-raised/40 sm:last:col-span-2 lg:last:col-span-1">
          <span className="block text-xs text-ink-3">{c.title}</span>
          <span className={`mt-0.5 flex items-center gap-1.5 text-[15px] font-semibold ${c.tone === "muted" ? "text-ink" : TONE_TEXT[c.tone]}`}>
            {c.tone === "muted" ? null : <ToneMark tone={c.tone} />}
            <span className="truncate">{c.head}</span>
          </span>
          <span className="mt-0.5 line-clamp-2 text-2xs text-ink-3">{c.note}</span>
        </a>
      ))}
    </nav>
  );
}

const ENTRY_TEXT: Record<TradePlan["entryType"], string> = {
  PULLBACK: "Buy within the zone around the last close.",
  BREAKOUT: "Buy only on a daily close above the entry.",
  HOLDING: "No new entry: the stop and levels for shares already held, measured from the last close.",
};
const ENTRY_KIND: Record<TradePlan["entryType"], string> = { PULLBACK: "Pullback entry", BREAKOUT: "Breakout entry", HOLDING: "For holders" };
const ENTRY_TERM: Record<TradePlan["entryType"], TermKey> = { PULLBACK: "pullback", BREAKOUT: "breakout", HOLDING: "forHolders" };

/** Everything behind one holding period's call: the idea, the plan, the evidence for and against, and when it stops holding. */
export function HorizonDetail({ row, verdict, open }: { row: StockSignalRow; verdict: Verdict | null; open: boolean }) {
  const s = row.detail;
  const plan = s.plan;
  return (
    <details id={`horizon-${row.horizon.toLowerCase()}`} open={open} className="panel group scroll-mt-20">
      <summary className="flex list-none items-center justify-between gap-3 rounded-panel px-4 py-3.5 transition-colors hover:bg-raised/30 sm:px-5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h2 className="text-[18px] leading-6 text-ink">{HORIZON_LABEL[row.horizon]} call</h2>
          <Rec rec={row.recommendation} />
          <span className="text-xs text-ink-3">{s.holding || HORIZON_SPAN[row.horizon]}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-ink-2">
          <span className="hidden group-open:inline">Hide</span>
          <span className="group-open:hidden">
            <span className="hidden sm:inline">Show the plan and reasons</span>
            <span className="sm:hidden">Show</span>
          </span>
          <Chevron className="transition-transform group-open:rotate-180" />
        </span>
      </summary>
      <div className="space-y-7 border-t border-line px-4 py-5 sm:px-5">
        {verdict && row.recommendation !== "INSUFFICIENT_DATA" ? (
          verdict.kind === "POSITIVE" ? (
            <p className="text-xs text-ink-3">{verdict.text}</p>
          ) : (
            <p className="flex gap-2 rounded-control border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
              <CautionIcon />
              {verdict.text}
            </p>
          )
        ) : null}
        <p className="max-w-[72ch] text-[15px] leading-7 text-ink">{s.thesis}</p>

        {plan ? <PlanBlock plan={plan} /> : null}

        <div className="grid gap-6 md:grid-cols-2">
          <FactorList title="What supports it" tone="up" factors={s.bullish} />
          <FactorList title="What argues against it" tone="down" factors={s.bearish} />
        </div>

        {s.reasons.length || s.invalidation.length ? (
          <div className="grid gap-6 md:grid-cols-2">
            {s.reasons.length ? <TextList title="How the rules reached this call" items={s.reasons} /> : null}
            {s.invalidation.length ? <TextList title="The call no longer stands if" items={s.invalidation} /> : null}
          </div>
        ) : null}

        <div>
          <h3 className="mb-2.5 text-[15px] text-ink">The evidence in brief</h3>
          <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
            {(
              [
                ["Technical", s.assessments.technical],
                ["Volume", s.assessments.volume],
                ["Market and sector", s.assessments.regime],
                ["Fundamental", s.assessments.fundamental],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="text-xs text-ink-3">{k}</dt>
                <dd className="text-ink-2">{v}</dd>
              </div>
            ))}
          </dl>
        </div>

        <details className="group/facts rounded-control border border-line">
          <summary className="flex list-none items-center justify-between gap-3 px-3.5 py-2.5 text-sm text-ink-2 transition-colors hover:text-ink">
            Facts, calculations, assumptions and opinion, kept apart
            <Chevron className="transition-transform group-open/facts:rotate-180" />
          </summary>
          <div className="space-y-4 border-t border-line px-3.5 py-3.5 text-sm">
            <Explained title="Facts, from the data" items={s.explanation.facts} />
            <Explained title="Calculations" items={s.explanation.calculations} />
            <Explained title="Assumptions" items={s.explanation.assumptions} />
            <div>
              <h4 className="mb-1 text-xs text-ink-3">Opinion: the model&apos;s call</h4>
              <p className="text-ink-2">{s.explanation.opinion}</p>
            </div>
          </div>
        </details>
      </div>
    </details>
  );
}

/** The plan drawn to scale, then each level with how far it is from the entry and how it was set. */
function PlanBlock({ plan }: { plan: TradePlan }) {
  const holding = plan.entryType === "HOLDING";
  const from = holding ? plan.reference : plan.entry;
  const ranged = !holding && Math.abs(plan.entryHigh - plan.entryLow) >= 0.005;
  const entry = holding ? price(plan.reference) : ranged ? `${price(plan.entryLow)}–${price(plan.entryHigh).replace("₹", "")}` : price(plan.entry);
  return (
    <section aria-label="Trade plan" className="rounded-card border border-line bg-well/60 p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-[15px] text-ink">{holding ? "Plan for shares you already hold" : "The trade plan"}</h3>
        <Term k={ENTRY_TERM[plan.entryType]} className="text-xs text-ink-3">
          {ENTRY_KIND[plan.entryType]}
        </Term>
      </div>
      <PriceLadder
        className="mt-3"
        levels={{ stop: plan.stop, entryLow: holding ? null : plan.entryLow, entryHigh: holding ? null : plan.entryHigh, close: plan.reference, target1: plan.target1, target2: plan.target2 }}
      />
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-4 lg:grid-cols-4">
        <PlanCell kind="stop" label={<Term k="stop">Stop</Term>} value={price(plan.stop)} note={pct(away(plan.stop, from), 1)} noteTone="down" basis={plan.stopBasis} />
        <PlanCell kind={holding ? "close" : "entry"} label={holding ? "Last close" : <Term k="entryZone">Entry</Term>} value={entry} basis={ENTRY_TEXT[plan.entryType]} />
        <PlanCell kind="target" label={<Term k="targets">Target 1</Term>} value={price(plan.target1)} note={rr(away(plan.target1, from), plan.rewardRisk1)} noteTone="up" basis={plan.target1Basis} />
        <PlanCell kind="target" label="Target 2" value={price(plan.target2)} note={rr(away(plan.target2, from), plan.rewardRisk2)} noteTone="up" basis={plan.target2Basis} />
      </dl>
      <p className="mt-4 border-t border-line pt-3 text-xs leading-5 text-ink-3">
        If the stop is hit you lose {price(plan.risk)} a share, {pct(plan.riskPct).replace("+", "")} of the {holding ? "last close" : "entry"}.
        {plan.gapRisk ? ` Gap risk: ${plan.gapRisk}.` : ""} The R beside each target is its <Term k="rewardRisk">reward to risk</Term>. These figures leave out
        brokerage, taxes and slippage.
      </p>
    </section>
  );
}

function PlanCell({ kind, label, value, note, noteTone, basis }: { kind: "stop" | "entry" | "target" | "close"; label: ReactNode; value: string; note?: string; noteTone?: "up" | "down"; basis?: string }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-xs text-ink-3">
        <Swatch kind={kind} />
        {label}
      </dt>
      <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{value}</dd>
      {note ? <dd className={`num text-xs ${noteTone === "up" ? "text-up" : noteTone === "down" ? "text-down" : "text-ink-3"}`}>{note}</dd> : null}
      {basis ? <dd className="mt-1 text-2xs text-ink-3">{basis}</dd> : null}
    </div>
  );
}

function FactorList({ title, tone, factors }: { title: string; tone: Tone; factors: Array<{ rule: string; label: string; detail: string; component: string }> }) {
  return (
    <div>
      <h3 className="mb-2.5 text-[15px] text-ink">{title}</h3>
      {factors.length ? (
        <ul className="space-y-2">
          {factors.map((f) => (
            <li key={f.rule} className="flex gap-2.5 text-sm leading-5">
              <ToneMark tone={tone} className="mt-[5px]" />
              <span className="min-w-0">
                <span className="text-ink-2">{f.label}</span> <span className="num text-xs text-ink-3">{f.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-3">Nothing of note.</p>
      )}
    </div>
  );
}

function TextList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className="mb-2.5 text-[15px] text-ink">{title}</h3>
      <ul className="list-disc space-y-1.5 pl-5 text-sm leading-5 text-ink-2 marker:text-ink-3">
        {items.map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
    </div>
  );
}

function Explained({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h4 className="mb-1 text-xs text-ink-3">{title}</h4>
      <ul className="list-disc space-y-0.5 pl-5 text-ink-2 marker:text-ink-3">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

/** The four headline scores the project shows for every stock: technical, momentum, fundamental and risk. */
export function ScoreSummary({ score: sc }: { score: StockScore }) {
  const riskTone = (v: number | null) => (v == null ? "neutral" : v < 25 ? "up" : v < 50 ? "hold" : v < 75 ? "warn" : "down");
  const items: Array<{ label: string; value: number | null; note: string; tone: "up" | "down" | "hold" | "warn" | "neutral" }> = [
    { label: "Technical", value: sc.summary.technical, note: "Trend, volume, price action and strength against the market", tone: scoreTone(sc.summary.technical) ?? "neutral" },
    { label: "Momentum", value: sc.summary.momentum, note: "How strongly the price is moving", tone: scoreTone(sc.summary.momentum) ?? "neutral" },
    {
      label: "Fundamental",
      value: sc.summary.fundamental,
      note: sc.summary.fundamental == null ? "No company fundamentals yet" : "Company quality and valuation",
      tone: scoreTone(sc.summary.fundamental) ?? "neutral",
    },
    { label: "Risk", value: sc.summary.risk, note: "Higher is riskier", tone: riskTone(sc.summary.risk) },
  ];
  return (
    <dl className="grid grid-cols-2 gap-px border-y border-line bg-line sm:grid-cols-4">
      {items.map((x) => (
        <div key={x.label} className="min-w-0 bg-panel px-4 py-3 sm:px-5">
          <dt className="text-xs text-ink-3">{x.label}</dt>
          <dd className="mt-0.5 flex items-baseline gap-1.5">
            <span className={`figure text-[24px] leading-7 font-semibold ${x.value == null ? "text-ink-3" : "text-ink"}`}>{score(x.value)}</span>
            {x.value != null ? <span className="text-2xs text-ink-3">of 100</span> : null}
          </dd>
          <dd>
            <Meter value={x.value} tone={x.tone} label={`${x.label} score`} className="mt-1.5 h-1" />
          </dd>
          <dd className="mt-1.5 text-2xs text-ink-3">{x.note}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The eight readings behind the score, and how much each holding period counts them. */
export function ComponentTable({ score: sc }: { score: StockScore }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="hidden text-xs text-ink-3 sm:table-row">
            <th colSpan={2} />
            <th colSpan={3} className="border-b border-line px-2.5 pt-2.5 pb-1 text-right font-normal sm:pr-5">
              How much it counts in each call
            </th>
          </tr>
          <tr className="border-b border-line text-left text-xs text-ink-3">
            <th className="px-4 py-2.5 font-normal sm:px-5">Reading</th>
            <th className="w-[34%] px-2.5 py-2.5 font-normal">Score (50 is neutral)</th>
            {HORIZONS.map((h) => (
              <th key={h} className="hidden px-2.5 py-2.5 text-right font-normal last:pr-5 sm:table-cell">
                {HORIZON_LABEL[h]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {COMPONENT_ORDER.map((k) => {
            const c = sc.components[k];
            return (
              <tr key={k} className="border-t border-line align-top first:border-t-0">
                <td className="px-4 py-2.5 sm:px-5">
                  <div className="text-ink">{COMPONENT_LABELS[k]}</div>
                  {c?.note ? <div className="text-2xs text-ink-3">{/no fundamental data|results filings have not been read|no company fundamentals/.test(c.note) ? "Not assessed: no company fundamentals yet" : c.note}</div> : null}
                </td>
                <td className="px-2.5 py-3">
                  <ScoreBar value={c?.score ?? null} label={COMPONENT_LABELS[k]} />
                </td>
                {HORIZONS.map((h) => {
                  const w = sc.horizons[h]?.weights[k];
                  return (
                    <td key={h} className="num hidden px-2.5 py-2.5 text-right text-ink-3 last:pr-5 sm:table-cell">
                      {w == null ? "—" : `${Math.round(w)}%`}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          <tr className="hidden border-t border-line-strong bg-raised/30 sm:table-row">
            <td className="px-4 py-2.5 font-medium text-ink sm:px-5">Score for the call</td>
            <td className="px-2.5 py-2.5 text-2xs text-ink-3">The weights are starting assumptions, not validated.</td>
            {HORIZONS.map((h) => (
              <td key={h} className="num px-2.5 py-2.5 text-right font-semibold text-ink last:pr-5">
                {score(sc.horizons[h]?.composite)}
              </td>
            ))}
          </tr>
          <tr className="border-t border-line-strong sm:hidden">
            <td colSpan={2} className="px-4 py-2.5 text-xs text-ink-3">
              Score for the call: {HORIZONS.map((h) => `${HORIZON_LABEL[h].toLowerCase()} ${score(sc.horizons[h]?.composite)}`).join(", ")}. How much each reading counts shows on a
              wider screen; the weights are starting assumptions, not validated.
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Every rule of every reading with its value, for the curious. */
export function RuleBreakdown({ score: sc }: { score: StockScore }) {
  return (
    <div className="grid gap-x-10 gap-y-5 px-4 pt-1 pb-5 sm:px-5 md:grid-cols-2">
      {COMPONENT_ORDER.map((k) => {
        const c = sc.components[k];
        if (!c || !c.rules.length) return null;
        return (
          <div key={k} className="min-w-0">
            <h3 className="mb-1.5 flex items-baseline justify-between gap-3 text-sm text-ink">
              {COMPONENT_LABELS[k]} <span className="num font-sans text-sm font-medium text-ink-2">{score(c.score)}</span>
            </h3>
            <ul className="space-y-1.5">
              {c.rules.map((r) => {
                const p = r.points;
                const tone: Tone = p == null ? "muted" : p >= 0.67 ? "up" : p <= 0.33 ? "down" : "hold";
                return (
                  <li key={r.key} className="flex gap-2 text-xs leading-[18px]">
                    <ToneMark tone={tone} className="mt-[5px]" />
                    <span className="min-w-0">
                      <span className="text-ink-2">{r.label}</span> <span className="num text-ink-3">{r.detail}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

const RISK_LEVELS = ["LOW", "MODERATE", "HIGH", "EXTREME"] as const;
const RISK_FILL: Record<(typeof RISK_LEVELS)[number], string> = { LOW: "bg-up", MODERATE: "bg-hold", HIGH: "bg-warn", EXTREME: "bg-down" };
const RISK_TEXT: Record<(typeof RISK_LEVELS)[number], string> = { LOW: "text-up", MODERATE: "text-ink", HIGH: "text-warn", EXTREME: "text-down" };
const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

/** How risky the stock is, the six readings behind that, and the checks that can block any call. */
export function RiskBlock({ score: sc }: { score: StockScore }) {
  const m = sc.risk.metrics;
  const level = sc.risk.level;
  const at = level ? RISK_LEVELS.indexOf(level) : -1;
  return (
    <div className="px-4 pb-5 sm:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="flex items-baseline gap-2 text-sm text-ink-2">
          <Term k="riskLevel" />
          <span className={`font-display text-[22px] leading-7 font-semibold ${level ? RISK_TEXT[level] : "text-ink-3"}`}>{level ? titleCase(level) : "Not known"}</span>
        </p>
        {sc.risk.score != null ? <span className="num text-xs text-ink-3">{Math.round(sc.risk.score)} of 100, higher is riskier</span> : null}
      </div>
      <div className="mt-2 grid grid-cols-4 gap-1" role="img" aria-label={level ? `Risk level ${level.toLowerCase()}, on a scale of low, moderate, high and extreme` : "Risk level not known"}>
        {RISK_LEVELS.map((l, i) => (
          <span key={l} className={`h-1.5 rounded-full ${level && i <= at ? RISK_FILL[level] : "bg-raised"}`} />
        ))}
      </div>
      <div className="mt-1 grid grid-cols-4 gap-1 text-2xs text-ink-3" aria-hidden="true">
        {RISK_LEVELS.map((l) => (
          <span key={l} className={l === level ? "text-ink-2" : ""}>
            {titleCase(l)}
          </span>
        ))}
      </div>
      {level === "HIGH" || level === "EXTREME" ? <p className="mt-2 text-xs text-warn">A {level.toLowerCase()} risk level keeps any call on this stock from being a strong buy.</p> : null}

      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
        <Metric label={<Term k="stockVolatility">Volatility</Term>} value={m.hv20Pct == null ? "—" : `${m.hv20Pct.toFixed(1)}%`} note="a year, from 20 sessions" />
        <Metric label={<Term k="atr">Daily range</Term>} value={m.atrPct == null ? "—" : `${m.atrPct.toFixed(2)}%`} note={sc.levels.atr == null ? "of the price (ATR)" : `of the price, ${price(sc.levels.atr)} (ATR)`} />
        <Metric label="Largest fall" value={m.maxDrawdown1yPct == null ? "—" : `${m.maxDrawdown1yPct.toFixed(1)}%`} note="from a peak, in a year" />
        <Metric label={<Term k="beta">Beta</Term>} value={m.beta == null ? "—" : m.beta.toFixed(2)} note="to Nifty 50, a year" />
        <Metric label={<Term k="gaps">Gap openings</Term>} value={m.gapSessionsPct == null ? "—" : `${m.gapSessionsPct.toFixed(1)}%`} note="of sessions, 3% or more" />
        <Metric label={<Term k="liquidity">Traded a day</Term>} value={m.medianTradedValueCr == null ? "—" : formatCrore(m.medianTradedValueCr, 1)} note="median of 20 sessions" />
      </dl>

      <h3 className="mt-6 mb-2.5 flex items-center gap-2 text-[15px] text-ink">
        Hard filters <Info k="hardFilters" />
      </h3>
      <ul className="space-y-2">
        {sc.filters.map((f) => (
          <li key={f.code} className="flex items-start gap-2.5 text-sm leading-5">
            <FilterBadge status={f.status} />
            <span className="min-w-0">
              <span className="text-ink-2">{f.label}</span> <span className="text-xs text-ink-3">{f.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FilterBadge({ status }: { status: StockScore["filters"][number]["status"] }) {
  const base = "inline-flex w-[6.6rem] shrink-0 items-center gap-1.5 rounded-full px-2 py-px text-2xs font-medium whitespace-nowrap";
  if (status === "PASS")
    return (
      <span className={`${base} bg-up-soft text-up`}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="m1.8 5.2 2.1 2.1 4.3-4.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Passed
      </span>
    );
  if (status === "FAIL")
    return (
      <span className={`${base} bg-down-soft text-down`}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="m2.4 2.4 5.2 5.2M7.6 2.4 2.4 7.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        Failed
      </span>
    );
  return (
    <span className={`${base} bg-raised text-ink-3`}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <circle cx="5" cy="5" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" />
      </svg>
      Not checked
    </span>
  );
}

function Metric({ label, value, note }: { label: ReactNode; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{value}</dd>
      {note ? <dd className="text-2xs text-ink-3">{note}</dd> : null}
    </div>
  );
}

type MapKind = "resistance" | "support" | "range" | "ma20" | "ma50" | "ma200" | "close";
/** The same colours as the averages on the price chart, so the list and the chart read together. */
const MA_FILL = { ma20: "bg-ma20", ma50: "bg-ma50", ma200: "bg-ma200" } as const;

function MapMark({ kind }: { kind: MapKind }) {
  if (kind === "close") return <span aria-hidden="true" className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-teal shadow-[0_0_0_3px_var(--color-teal-soft)]" />;
  if (kind === "ma20" || kind === "ma50" || kind === "ma200") return <span aria-hidden="true" className={`inline-block h-0.5 w-3 shrink-0 rounded-full ${MA_FILL[kind]}`} />;
  if (kind === "range") return <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-[2px] border border-ink-3" />;
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rotate-45 ${kind === "resistance" ? "bg-ink-3" : "border border-ink-3"}`} />;
}

/** Every level that matters, highest first, with the last close in its place and each level's distance from it. */
export function LevelsBlock({ score: sc }: { score: StockScore }) {
  const l = sc.levels;
  const r = sc.returns;
  const close = sc.close;
  const rows: Array<{ key: string; label: string; price: number; kind: MapKind }> = [];
  const add = (key: string, label: string, v: number | null, kind: MapKind) => {
    if (v != null && Number.isFinite(v)) rows.push({ key, label, price: v, kind });
  };
  for (const x of l.resistances.slice(0, 3)) add(`r${x.price}`, `Resistance, ${x.touches} touches`, x.price, "resistance");
  for (const x of l.supports.slice(0, 3)) add(`s${x.price}`, `Support, ${x.touches} touches`, x.price, "support");
  add("h52", "52-week high", l.high52, "range");
  add("l52", "52-week low", l.low52, "range");
  add("ma20", "20-day average", l.sma20, "ma20");
  add("ma50", "50-day average", l.sma50, "ma50");
  add("ma200", "200-day average", l.sma200, "ma200");
  add("close", "Last close", close, "close");
  rows.sort((a, b) => b.price - a.price || (a.kind === "close" ? -1 : b.kind === "close" ? 1 : 0));
  const pts = (v: number | null) => (v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(1)} pts`);

  return (
    <div className="grid gap-x-8 gap-y-6 px-4 pb-5 sm:px-5 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <h3 className="mb-2 flex items-center gap-2 text-[15px] text-ink">
          Price levels, highest first <Info k="supportResistance" />
        </h3>
        <dl className="text-sm">
          {rows.map((x) =>
            x.kind === "close" ? (
              <div key={x.key} className="-mx-2 my-0.5 grid grid-cols-[1fr_auto_3.4rem] items-center gap-3 rounded-control bg-teal-soft px-2 py-1.5">
                <dt className="flex items-center gap-2.5 font-medium text-ink">
                  <MapMark kind="close" />
                  {x.label}
                </dt>
                <dd className="num font-semibold text-ink">{price(x.price)}</dd>
                <dd className="text-right text-2xs text-ink-3">here</dd>
              </div>
            ) : (
              <div key={x.key} className="grid grid-cols-[1fr_auto_3.4rem] items-center gap-3 border-b border-line/70 py-1.5 last:border-b-0">
                <dt className="flex min-w-0 items-center gap-2.5 leading-5 text-ink-2">
                  <MapMark kind={x.kind} />
                  <span>{x.label}</span>
                </dt>
                <dd className="num text-ink">{price(x.price)}</dd>
                <dd className="num text-right text-xs text-ink-3">{close ? pct((x.price / close - 1) * 100, 1) : "—"}</dd>
              </div>
            ),
          )}
        </dl>
        <p className="mt-2 text-2xs text-ink-3">Adjusted for splits and bonuses. The right column is the distance from the last close.</p>
      </div>
      <div className="min-w-0">
        <h3 className="mb-2 flex items-center gap-2 text-[15px] text-ink">
          Returns <Info k="relativeStrength" />
        </h3>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-xs text-ink-3">
              <th className="py-1.5 text-left font-normal">Over</th>
              <th className="py-1.5 text-right font-normal">The stock</th>
              <th className="py-1.5 text-right font-normal">vs Nifty 50</th>
            </tr>
          </thead>
          <tbody>
            {(
              [
                ["3 months", r.r3m, r.rel3m],
                ["6 months", r.r6m, r.rel6m],
                ["12 months", r.r12m, null],
              ] as const
            ).map(([label, own, rel]) => (
              <tr key={label} className="border-b border-line/70">
                <td className="py-1.5 text-ink-2">{label}</td>
                <td className={`num py-1.5 text-right ${TONE_TEXT[toneOf(own)]}`}>{pct(own, 1)}</td>
                <td className={`num py-1.5 text-right ${TONE_TEXT[toneOf(rel)]}`}>{pts(rel)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-3 flex items-baseline justify-between gap-3 text-sm leading-5">
          <Term k="mansfield" className="text-ink-2" />
          <span className={`num ${TONE_TEXT[toneOf(r.mansfield)]}`}>{pct(r.mansfield, 1)}</span>
        </div>
        <p className="mt-2 text-2xs text-ink-3">Price only, without dividends. Points are the gap to Nifty 50&apos;s own return.</p>
      </div>
    </div>
  );
}

const TH = "px-2.5 py-2.5 font-normal";
const TH_EDGE = "px-4 py-2.5 font-normal sm:px-5";
const TD = "px-2.5 py-2.5";
const TD_EDGE = "px-4 py-2.5 sm:px-5";

function Arrow() {
  return (
    <svg width="12" height="12" viewBox="0 0 20 20" aria-label="to" role="img" className="shrink-0 text-ink-3">
      <path d="M4 10h11.5M11 5.5 15.5 10 11 14.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Every change of call for this stock, newest first. */
export function HistoryTable({ rows }: { rows: LogRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[600px] text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs text-ink-3">
            <th className={TH_EDGE}>Session</th>
            <th className={TH}>Holding period</th>
            <th className={TH}>Call</th>
            <th className={`${TH} text-right`}>Score</th>
            <th className={`${TH} text-right`}>Close</th>
            <th className={TH_EDGE}>What changed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-line align-top transition-colors first:border-t-0 hover:bg-raised/40">
              <td className={`num ${TD_EDGE} whitespace-nowrap text-ink-2`}>{formatDate(r.date)}</td>
              <td className={`${TD} text-ink-3`}>{HORIZON_LABEL[r.horizon]}</td>
              <td className={TD}>
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  {r.previous ? (
                    <>
                      <Rec rec={r.previous} plain className="text-xs opacity-75" />
                      <Arrow />
                    </>
                  ) : null}
                  <Rec rec={r.recommendation} plain />
                  {r.previous ? null : <span className="text-2xs text-ink-3">first call</span>}
                </span>
              </td>
              <td className={`num ${TD} text-right text-ink`}>{score(r.composite)}</td>
              <td className={`num ${TD} text-right text-ink-2`}>{price(r.reference)}</td>
              <td className={`${TD_EDGE} max-w-[46ch] text-xs text-ink-3`}>{r.change}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const OUTCOME_LABEL: Record<string, string> = { PENDING: "Waiting for entry", NO_ENTRY: "No entry", SKIPPED: "Skipped", OPEN: "Open", CLOSED: "Closed" };

/** What this stock's buy calls went on to do on paper. */
export function OutcomesTable({ rows }: { rows: OutcomeRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[600px] text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs text-ink-3">
            <th className={TH_EDGE}>Call made</th>
            <th className={TH}>Holding period</th>
            <th className={TH}>Status</th>
            <th className={`${TH} text-right`}>Entry</th>
            <th className={`${TH} text-right`}>Result after costs</th>
            <th className={TH_EDGE}>Exit</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.signalLogId} className="border-t border-line align-top transition-colors first:border-t-0 hover:bg-raised/40">
              <td className={`num ${TD_EDGE} whitespace-nowrap text-ink-2`}>{formatDate(r.signalDate)}</td>
              <td className={`${TD} text-ink-3`}>{HORIZON_LABEL[r.horizon]}</td>
              <td className={`${TD} text-ink-2`}>
                {OUTCOME_LABEL[r.status] ?? r.status}
                {r.reason ? <span className="block text-2xs text-ink-3">{r.reason}</span> : null}
              </td>
              <td className={`num ${TD} text-right text-ink-2`}>{r.entryPrice == null ? "—" : price(r.entryPrice)}</td>
              <td className={`num ${TD} text-right font-medium ${TONE_TEXT[toneOf(r.netReturnPct)]}`}>{pct(r.netReturnPct)}</td>
              <td className={`${TD_EDGE} text-xs text-ink-3`}>{r.exitDate ? `${formatDate(r.exitDate)}${r.exitReason ? `, ${r.exitReason.toLowerCase().replace(/_/g, " ")}` : ""}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
