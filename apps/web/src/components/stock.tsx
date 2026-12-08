import type { Horizon, StockScore } from "@fd/quant";
import { COMPONENT_LABELS } from "@fd/quant";
import type { LogRow, OutcomeRow, StockSignalRow } from "@/lib/server/queries";
import {
  HORIZON_LABEL,
  HORIZON_SPAN,
  REC_LABEL,
  REC_TONE,
  TONE_TEXT,
  formatCrore,
  formatDate,
  pct,
  price,
  ratio,
  score,
  toneOf,
  type Tone,
} from "@/lib/format";
import type { Verdict } from "@/lib/verdict";
import { PriceLadder } from "./PriceLadder";
import { Rec } from "./Rec";
import { Swatch } from "./signals";

type ComponentKey = keyof typeof COMPONENT_LABELS;
const COMPONENT_ORDER: ComponentKey[] = ["trend", "momentum", "volume", "priceAction", "relativeStrength", "regime", "fundamentalQuality", "valuation"];

/** A 0–100 score as a bar with its number; nothing drawn when the score is missing. */
export function ScoreBar({ value, label }: { value: number | null; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="relative h-1.5 flex-1 rounded-sm bg-raised" role="img" aria-label={`${label}: ${value == null ? "not available" : `${Math.round(value)} of 100`}`}>
        {value != null ? <span className="absolute inset-y-0 left-0 rounded-sm bg-ink-2" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /> : null}
        <span className="absolute inset-y-0 left-1/2 w-px bg-line-strong" aria-hidden="true" />
      </div>
      <span className="num w-7 text-right text-sm text-ink">{score(value)}</span>
    </div>
  );
}

/** One horizon's call at a glance, for the column beside the chart. */
export function HorizonSummary({ row, verdict }: { row: StockSignalRow; verdict: Verdict | null }) {
  const s = row.detail;
  return (
    <a href={`#horizon-${row.horizon.toLowerCase()}`} className="block border-t border-line px-4 py-3 first:border-t-0 hover:bg-raised/40">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-ink">
          {HORIZON_LABEL[row.horizon]} <span className="text-ink-3">{HORIZON_SPAN[row.horizon]}</span>
        </span>
        <Rec rec={row.recommendation} className="text-sm" />
      </div>
      <div className="mt-0.5 flex flex-wrap gap-x-4 text-xs text-ink-3">
        <span>
          Score <span className="num text-ink-2">{score(s.composite)}</span>
        </span>
        <span>
          Confidence <span className="num text-ink-2">{score(s.confidence)}</span>
        </span>
        <span>Since {formatDate(row.since, { year: false })}</span>
      </div>
      {verdict && verdict.kind !== "POSITIVE" && row.recommendation !== "INSUFFICIENT_DATA" ? <p className="mt-1 text-2xs text-warn">{verdict.text}</p> : null}
    </a>
  );
}

const ENTRY_TEXT: Record<string, string> = {
  PULLBACK: "Pullback: buy within the zone around the last close.",
  BREAKOUT: "Breakout: buy only on a daily close above the entry.",
  HOLDING: "For holders: no new entry; the stop and levels for a position already held, from the last close.",
};

/** Everything behind one horizon's call: the plan, the thesis, the evidence for and against, and when it stops holding. */
export function HorizonDetail({ row, verdict, open }: { row: StockSignalRow; verdict: Verdict | null; open: boolean }) {
  const s = row.detail;
  const plan = s.plan;
  return (
    <details id={`horizon-${row.horizon.toLowerCase()}`} open={open} className="panel group scroll-mt-16">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
        <span className="flex items-baseline gap-3">
          <h2 className="text-base text-ink">
            {HORIZON_LABEL[row.horizon]} <span className="font-sans text-sm font-normal text-ink-3">{s.holding || HORIZON_SPAN[row.horizon]}</span>
          </h2>
          <Rec rec={row.recommendation} className="text-sm" />
        </span>
        <span className="text-xs text-ink-3 group-open:hidden">Show</span>
        <span className="hidden text-xs text-ink-3 group-open:inline">Hide</span>
      </summary>
      <div className="space-y-4 border-t border-line px-4 py-4">
        {verdict && row.recommendation !== "INSUFFICIENT_DATA" ? (
          <p className={`text-xs ${verdict.kind === "POSITIVE" ? "text-ink-3" : "text-warn"}`}>{verdict.text}</p>
        ) : null}
        <p className="max-w-[75ch] text-sm leading-6 text-ink-2">{s.thesis}</p>

        {plan ? (
          <div>
            <PriceLadder levels={{ stop: plan.stop, entryLow: plan.entryType === "HOLDING" ? null : plan.entryLow, entryHigh: plan.entryType === "HOLDING" ? null : plan.entryHigh, close: plan.reference, target1: plan.target1, target2: plan.target2 }} />
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
              <div>
                <dt className="flex items-center gap-1.5 text-xs text-ink-3"><Swatch kind="stop" />Stop</dt>
                <dd className="num text-ink">{price(plan.stop)}</dd>
                <dd className="text-2xs text-ink-3">{plan.stopBasis}</dd>
              </div>
              <div>
                <dt className="flex items-center gap-1.5 text-xs text-ink-3"><Swatch kind={plan.entryType === "HOLDING" ? "close" : "entry"} />{plan.entryType === "HOLDING" ? "Last close" : "Entry"}</dt>
                <dd className="num text-ink">
                  {plan.entryType === "HOLDING" || Math.abs(plan.entryHigh - plan.entryLow) < 0.005 ? price(plan.entryType === "HOLDING" ? plan.reference : plan.entry) : `${price(plan.entryLow)}–${price(plan.entryHigh).replace("₹", "")}`}
                </dd>
                <dd className="text-2xs text-ink-3">{ENTRY_TEXT[plan.entryType]}</dd>
              </div>
              <div>
                <dt className="flex items-center gap-1.5 text-xs text-ink-3"><Swatch kind="target" />Target 1</dt>
                <dd className="num text-ink">
                  {price(plan.target1)} <span className="text-ink-3">{ratio(plan.rewardRisk1)}</span>
                </dd>
                <dd className="text-2xs text-ink-3">{plan.target1Basis}</dd>
              </div>
              <div>
                <dt className="flex items-center gap-1.5 text-xs text-ink-3"><Swatch kind="target" />Target 2</dt>
                <dd className="num text-ink">
                  {price(plan.target2)} <span className="text-ink-3">{ratio(plan.rewardRisk2)}</span>
                </dd>
                <dd className="text-2xs text-ink-3">{plan.target2Basis}</dd>
              </div>
            </dl>
            <p className="mt-2 text-xs text-ink-3">
              Risk {price(plan.risk)} a share ({pct(plan.riskPct).replace("+", "")} of the {plan.entryType === "HOLDING" ? "last close" : "entry"}). {plan.gapRisk ? `Gap risk: ${plan.gapRisk}.` : ""} Risk and reward
              leave out brokerage, taxes and slippage.
            </p>
          </div>
        ) : null}

        <div className="grid gap-4 md:grid-cols-2">
          <FactorList title="For" tone="up" factors={s.bullish} />
          <FactorList title="Against" tone="down" factors={s.bearish} />
        </div>

        {s.reasons.length ? (
          <div>
            <h3 className="mb-1 text-xs font-normal text-ink-3">Why this call</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink-2 marker:text-ink-3">
              {s.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {s.invalidation.length ? (
          <div>
            <h3 className="mb-1 text-xs font-normal text-ink-3">The call no longer stands if</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink-2 marker:text-ink-3">
              {s.invalidation.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {(
            [
              ["Technical", s.assessments.technical],
              ["Volume", s.assessments.volume],
              ["Market and sector", s.assessments.regime],
              ["Fundamental", s.assessments.fundamental],
            ] as const
          ).map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-ink-3">{k}</dt>
              <dd className="text-ink-2">{v}</dd>
            </div>
          ))}
        </dl>

        <details className="rounded border border-line">
          <summary className="cursor-pointer px-3 py-2 text-sm text-ink-2">Facts, calculations, assumptions and opinion</summary>
          <div className="space-y-3 border-t border-line px-3 py-3 text-sm">
            <Explained title="Facts (from the data)" items={s.explanation.facts} />
            <Explained title="Calculations" items={s.explanation.calculations} />
            <Explained title="Assumptions" items={s.explanation.assumptions} />
            <div>
              <h4 className="text-xs text-ink-3">Opinion (the model&apos;s call)</h4>
              <p className="text-ink-2">{s.explanation.opinion}</p>
            </div>
          </div>
        </details>
      </div>
    </details>
  );
}

function FactorList({ title, tone, factors }: { title: string; tone: Tone; factors: Array<{ rule: string; label: string; detail: string; component: string }> }) {
  return (
    <div>
      <h3 className="mb-1 text-xs font-normal text-ink-3">{title}</h3>
      {factors.length ? (
        <ul className="space-y-1.5">
          {factors.map((f) => (
            <li key={f.rule} className="flex gap-2 text-sm">
              <span className={`mt-0.5 shrink-0 text-xs ${TONE_TEXT[tone]}`} aria-hidden="true">
                {tone === "up" ? "▲" : "▼"}
              </span>
              <span className="min-w-0">
                <span className="text-ink-2">{f.label}</span> <span className="num text-xs text-ink-3">{f.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-3">None of note.</p>
      )}
    </div>
  );
}

function Explained({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h4 className="text-xs text-ink-3">{title}</h4>
      <ul className="list-disc space-y-0.5 pl-5 text-ink-2 marker:text-ink-3">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

/** The eight components behind the composite, and each horizon's weights. */
export function ComponentTable({ score: sc }: { score: StockScore }) {
  const horizons: Horizon[] = ["SWING", "POSITIONAL", "INVESTMENT"];
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-ink-3">
            <th className="px-4 py-1.5 font-normal">Component</th>
            <th className="w-[38%] px-2 py-1.5 font-normal">Score</th>
            {horizons.map((h) => (
              <th key={h} className="hidden px-2 py-1.5 text-right font-normal sm:table-cell">
                {HORIZON_LABEL[h]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {COMPONENT_ORDER.map((k) => {
            const c = sc.components[k];
            return (
              <tr key={k} className="border-t border-line align-top">
                <td className="px-4 py-2">
                  <div className="text-ink">{COMPONENT_LABELS[k]}</div>
                  {c?.note ? <div className="text-2xs text-ink-3">{/no fundamental data/.test(c.note) ? "Not assessed: no fundamental data yet" : c.note}</div> : null}
                </td>
                <td className="px-2 py-2.5">
                  <ScoreBar value={c?.score ?? null} label={COMPONENT_LABELS[k]} />
                </td>
                {horizons.map((h) => {
                  const w = sc.horizons[h]?.weights[k];
                  return (
                    <td key={h} className="num hidden px-2 py-2 text-right text-ink-3 sm:table-cell">
                      {w == null ? "—" : `${Math.round(w)}%`}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          <tr className="hidden border-t border-line-strong sm:table-row">
            <td className="px-4 py-2 text-ink">Composite</td>
            <td className="px-2 py-2 text-2xs text-ink-3">Weights are starting hypotheses, not validated.</td>
            {horizons.map((h) => (
              <td key={h} className="num px-2 py-2 text-right text-ink">
                {score(sc.horizons[h]?.composite)}
              </td>
            ))}
          </tr>
          <tr className="border-t border-line-strong sm:hidden">
            <td colSpan={2} className="px-4 py-2 text-xs text-ink-3">
              Composite: {horizons.map((h) => `${HORIZON_LABEL[h].toLowerCase()} ${score(sc.horizons[h]?.composite)}`).join(", ")}. Weights per horizon on a wider screen;
              they are starting hypotheses, not validated.
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Every rule of one component with its reading, for the curious. */
export function RuleBreakdown({ score: sc }: { score: StockScore }) {
  return (
    <div className="grid gap-x-8 gap-y-4 px-4 pb-4 md:grid-cols-2">
      {COMPONENT_ORDER.map((k) => {
        const c = sc.components[k];
        if (!c || !c.rules.length) return null;
        return (
          <div key={k} className="min-w-0">
            <h3 className="mb-1 text-xs font-normal text-ink-3">
              {COMPONENT_LABELS[k]} <span className="num text-ink-2">{score(c.score)}</span>
            </h3>
            <ul className="space-y-1">
              {c.rules.map((r) => {
                const p = r.points;
                const tone: Tone = p == null ? "muted" : p >= 0.67 ? "up" : p <= 0.33 ? "down" : "hold";
                return (
                  <li key={r.key} className="flex gap-2 text-xs leading-4">
                    <span className={`mt-0.5 shrink-0 ${TONE_TEXT[tone]}`} aria-hidden="true">
                      {p == null ? "○" : tone === "up" ? "▲" : tone === "down" ? "▼" : "▬"}
                    </span>
                    <span>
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

const RISK_TONE: Record<string, Tone> = { LOW: "up", MODERATE: "hold", HIGH: "warn", EXTREME: "down" };

export function RiskBlock({ score: sc }: { score: StockScore }) {
  const m = sc.risk.metrics;
  const level = sc.risk.level;
  return (
    <div className="px-4 pb-3">
      <p className="text-sm text-ink-2">
        Risk level{" "}
        <span className={`font-medium ${TONE_TEXT[RISK_TONE[level ?? ""] ?? "muted"]}`}>{level ? level.charAt(0) + level.slice(1).toLowerCase() : "not known"}</span>
        {sc.risk.score != null ? (
          <span className="text-ink-3">
            {" "}
            (<span className="num">{Math.round(sc.risk.score)}</span> of 100, higher is riskier; sets no score, only filters and position size)
          </span>
        ) : null}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        <Metric label="Volatility, 20 sessions" value={m.hv20Pct == null ? "—" : `${m.hv20Pct.toFixed(1)}% a year`} />
        <Metric label="Average true range" value={m.atrPct == null ? "—" : `${m.atrPct.toFixed(2)}% of price`} />
        <Metric label="Largest fall in a year" value={m.maxDrawdown1yPct == null ? "—" : `${m.maxDrawdown1yPct.toFixed(1)}%`} />
        <Metric label="Beta to Nifty 50" value={m.beta == null ? "—" : m.beta.toFixed(2)} />
        <Metric label="Sessions with a 3% gap" value={m.gapSessionsPct == null ? "—" : `${m.gapSessionsPct.toFixed(1)}%`} />
        <Metric label="Median traded value" value={m.medianTradedValueCr == null ? "—" : `${formatCrore(m.medianTradedValueCr, 1)} a day`} />
      </dl>
      <h3 className="mt-4 mb-1 text-xs font-normal text-ink-3">Hard filters (a failed filter blocks a call whatever the score)</h3>
      <ul className="space-y-1">
        {sc.filters.map((f) => (
          <li key={f.code} className="flex gap-2 text-sm">
            <span className={`shrink-0 text-xs ${f.status === "PASS" ? "text-up" : f.status === "FAIL" ? "text-down" : "text-ink-3"}`}>
              {f.status === "PASS" ? "Pass" : f.status === "FAIL" ? "Fail" : "Not checked"}
            </span>
            <span className="min-w-0">
              <span className="text-ink-2">{f.label}</span> <span className="text-xs text-ink-3">{f.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="num text-ink">{value}</dd>
    </div>
  );
}

export function LevelsBlock({ score: sc }: { score: StockScore }) {
  const l = sc.levels;
  const r = sc.returns;
  return (
    <div className="grid gap-4 px-4 pb-3 sm:grid-cols-2">
      <div>
        <h3 className="mb-1 text-xs font-normal text-ink-3">Price levels (adjusted)</h3>
        <dl className="space-y-1 text-sm">
          {l.resistances.slice(0, 3).reverse().map((x) => (
            <Row key={`r${x.price}`} label={`Resistance, ${x.touches} touches`} value={price(x.price)} />
          ))}
          <Row label="52-week high" value={price(l.high52)} />
          <Row label="20-day average" value={price(l.sma20)} />
          <Row label="50-day average" value={price(l.sma50)} />
          <Row label="200-day average" value={price(l.sma200)} />
          <Row label="52-week low" value={price(l.low52)} />
          {l.supports.slice(0, 3).map((x) => (
            <Row key={`s${x.price}`} label={`Support, ${x.touches} touches`} value={price(x.price)} />
          ))}
          <Row label="ATR (14)" value={price(l.atr)} />
        </dl>
      </div>
      <div>
        <h3 className="mb-1 text-xs font-normal text-ink-3">Returns (price only)</h3>
        <dl className="space-y-1 text-sm">
          <Row label="3 months" value={pct(r.r3m, 1)} tone={toneOf(r.r3m)} />
          <Row label="6 months" value={pct(r.r6m, 1)} tone={toneOf(r.r6m)} />
          <Row label="12 months" value={pct(r.r12m, 1)} tone={toneOf(r.r12m)} />
          <Row label="3 months against Nifty 50" value={pct(r.rel3m, 1)} tone={toneOf(r.rel3m)} />
          <Row label="6 months against Nifty 50" value={pct(r.rel6m, 1)} tone={toneOf(r.rel6m)} />
          <Row label="Mansfield relative strength" value={r.mansfield == null ? "—" : r.mansfield.toFixed(2)} tone={toneOf(r.mansfield)} />
        </dl>
      </div>
    </div>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/60 pb-1">
      <dt className="text-ink-3">{label}</dt>
      <dd className={`num ${tone ? TONE_TEXT[tone] : "text-ink"}`}>{value}</dd>
    </div>
  );
}

export function HistoryTable({ rows }: { rows: LogRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-sm">
        <thead>
          <tr className="text-left text-xs text-ink-3">
            <th className="px-4 py-1.5 font-normal">Session</th>
            <th className="px-2 py-1.5 font-normal">Horizon</th>
            <th className="px-2 py-1.5 font-normal">Call</th>
            <th className="px-2 py-1.5 text-right font-normal">Score</th>
            <th className="px-2 py-1.5 text-right font-normal">Close</th>
            <th className="px-4 py-1.5 font-normal">What changed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-line align-top">
              <td className="num px-4 py-2 whitespace-nowrap text-ink-2">{formatDate(r.date)}</td>
              <td className="px-2 py-2 text-ink-3">{HORIZON_LABEL[r.horizon]}</td>
              <td className="px-2 py-2 whitespace-nowrap">
                {r.previous ? <span className={`${TONE_TEXT[REC_TONE[r.previous]]} opacity-80`}>{REC_LABEL[r.previous]} → </span> : null}
                <span className={TONE_TEXT[REC_TONE[r.recommendation]]}>{REC_LABEL[r.recommendation]}</span>
              </td>
              <td className="num px-2 py-2 text-right text-ink">{score(r.composite)}</td>
              <td className="num px-2 py-2 text-right text-ink-2">{price(r.reference)}</td>
              <td className="max-w-[46ch] px-4 py-2 text-xs text-ink-3">{r.change}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const OUTCOME_LABEL: Record<string, string> = { PENDING: "Waiting for entry", NO_ENTRY: "No entry", SKIPPED: "Skipped", OPEN: "Open", CLOSED: "Closed" };

export function OutcomesTable({ rows }: { rows: OutcomeRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-sm">
        <thead>
          <tr className="text-left text-xs text-ink-3">
            <th className="px-4 py-1.5 font-normal">Signal</th>
            <th className="px-2 py-1.5 font-normal">Horizon</th>
            <th className="px-2 py-1.5 font-normal">Status</th>
            <th className="px-2 py-1.5 text-right font-normal">Entry</th>
            <th className="px-2 py-1.5 text-right font-normal">Net return</th>
            <th className="px-4 py-1.5 font-normal">Exit</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.signalLogId} className="border-t border-line">
              <td className="num px-4 py-2 whitespace-nowrap text-ink-2">{formatDate(r.signalDate)}</td>
              <td className="px-2 py-2 text-ink-3">{HORIZON_LABEL[r.horizon]}</td>
              <td className="px-2 py-2 text-ink-2">
                {OUTCOME_LABEL[r.status] ?? r.status}
                {r.reason ? <span className="block text-2xs text-ink-3">{r.reason}</span> : null}
              </td>
              <td className="num px-2 py-2 text-right text-ink-2">{r.entryPrice == null ? "—" : `${price(r.entryPrice)}`}</td>
              <td className={`num px-2 py-2 text-right ${TONE_TEXT[toneOf(r.netReturnPct)]}`}>{pct(r.netReturnPct)}</td>
              <td className="px-4 py-2 text-xs text-ink-3">{r.exitDate ? `${formatDate(r.exitDate)}${r.exitReason ? `, ${r.exitReason.toLowerCase().replace(/_/g, " ")}` : ""}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
