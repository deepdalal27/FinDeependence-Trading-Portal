import type { ReactNode } from "react";
import type { BreadthPoint, ExchangeBreadth, IndexSeries, OutcomeGroup, RegimeNow, RegimePoint, SectorRow } from "@/lib/server/queries";
import {
  HORIZON_LABEL,
  QUADRANT_LABEL,
  QUADRANT_TONE,
  REGIME_LABEL,
  REGIME_MEANS,
  REGIME_TECH,
  REGIME_TONE,
  TONE_TEXT,
  formatDate,
  int,
  level,
  pct,
  score,
  toneOf,
  type Tone,
} from "@/lib/format";
import { LineChart, type ChartBand } from "./LineChart";
import { Meter } from "./Panel";
import { Sparkline } from "./Sparkline";
import { Term } from "./Term";
import { MoodGlyph } from "./icons";
import { LiveIndexDay, LiveIndexLevel } from "./live";

const VOL_LABEL: Record<string, string> = { CALM: "Calm", NORMAL: "Normal", ELEVATED: "Elevated", EXTREME: "Extreme" };
const LEAD_LABEL: Record<string, string> = { BROAD: "Broad", LARGE_CAP_LED: "Large caps lead", MIXED: "Mixed" };
const BAND_COLOR: Record<string, string> = {
  BULLISH: "var(--color-up)",
  BEARISH: "var(--color-down)",
  SIDEWAYS: "var(--color-hold)",
  INSUFFICIENT_DATA: "var(--color-line-strong)",
};

/** Runs of one regime label, as shaded stretches of the chart. */
function regimeBands(points: RegimePoint[]): ChartBand[] {
  const out: ChartBand[] = [];
  points.forEach((p, i) => {
    const last = out.at(-1);
    if (last && last.label === (REGIME_LABEL[p.label] ?? p.label)) last.to = i;
    else out.push({ from: i, to: i, color: BAND_COLOR[p.label] ?? BAND_COLOR.INSUFFICIENT_DATA!, label: REGIME_LABEL[p.label] ?? p.label });
  });
  return out;
}

/** The regime's own thresholds: trend 60 and 40, participation 50 (with under 40 read as weak). */
const trendTone = (v: number | null | undefined): Tone => (v == null ? "muted" : v >= 60 ? "up" : v <= 40 ? "down" : "hold");
const partTone = (v: number | null | undefined): Tone => (v == null ? "muted" : v >= 50 ? "up" : v < 40 ? "down" : "hold");
const meterTone = (t: Tone) => (t === "muted" ? "neutral" : t);

function trendNote(v: number | null | undefined, name: string) {
  if (v == null) return `Not enough history to read ${name}'s trend.`;
  if (v >= 60) return `${name} is in a rising trend.`;
  if (v <= 40) return `${name} is in a falling trend.`;
  return `${name} has no clear trend either way.`;
}

function participationNote(v: number | null | undefined, above200: number | null) {
  const share = above200 != null ? ` ${Math.round(above200)}% of stocks are above their 200-day average.` : "";
  if (v == null) return "Not enough stocks with history to measure.";
  if (v >= 60) return `Most stocks are joining in.${share}`;
  if (v >= 50) return `Just over half of the market is joining in.${share}`;
  if (v >= 40) return `Fewer than half of stocks are joining in.${share}`;
  return `Few stocks are joining in.${share}`;
}

/**
 * The headline of Today: what kind of market this is in plain words, what that means for the calls, Nifty 50's year
 * with the mood of every session behind it, and the four readings it comes from. The rules themselves are one tap away.
 */
export function MarketMood({ regime, history }: { regime: RegimeNow; history: RegimePoint[] }) {
  const r = regime.report;
  const tone: Tone = REGIME_TONE[regime.label] ?? "muted";
  const vix = r.volatility?.vix;
  const vixPct = r.volatility?.vixPercentile;
  const lead = r.leadership;
  const above200 = (r.breadth?.rules ?? []).find((x) => x.key === "pctAbove200")?.value ?? null;
  const line = history.map((p) => ({ date: p.date, value: p.close }));
  const hasLine = line.filter((p) => p.value != null).length > 20;
  const bands = regimeBands(history);
  const shown = [...new Set(history.map((p) => p.label))];
  const rules = [...(r.trend?.rules ?? []), ...(r.breadth?.rules ?? [])];
  const trendName = r.trend?.name ?? "Nifty 50";

  return (
    <section className="panel overflow-hidden" aria-labelledby="mood-title">
      <div className="px-4 pt-4 sm:px-6 sm:pt-5">
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-ink-3">
          <Term k="regime">Market mood</Term>
          <span>at the close of {formatDate(regime.date, { weekday: true })}</span>
        </p>
        <div className="mt-1.5 flex flex-wrap items-end gap-x-7 gap-y-1">
          <h1 id="mood-title" className={`flex items-center gap-3 text-[44px] leading-[50px] font-semibold sm:text-[56px] sm:leading-[62px] ${TONE_TEXT[tone]}`}>
            <MoodGlyph label={regime.label} className="h-6 w-6 sm:h-7 sm:w-7" />
            {REGIME_LABEL[regime.label] ?? regime.label}
          </h1>
          <p className="pb-2 text-sm text-ink-3 sm:pb-2.5">
            <span className="figure mr-1 text-[26px] leading-none font-semibold text-ink">{score(regime.score)}</span>
            of 100, <Term k="moodScore">mood score</Term>
          </p>
        </div>
        <p className="mt-2 max-w-[64ch] text-[15px] leading-6 text-ink-2">
          {regime.since && regime.label !== "INSUFFICIENT_DATA" ? (
            <>
              A {REGIME_TECH[regime.label]} market for <span className="num text-ink">{int(regime.sessionsInRegime)}</span>{" "}
              {regime.sessionsInRegime === 1 ? "session" : "sessions"}, since{" "}
              {formatDate(regime.since)}.{" "}
            </>
          ) : null}
          {REGIME_MEANS[regime.label] ?? ""}
        </p>
      </div>

      {hasLine ? (
        <figure className="mt-3 px-1 sm:px-3">
          <LineChart
            ariaLabel={`${trendName} closes over the last year, shaded by the market mood of each session`}
            height={212}
            format="number2"
            area
            endLabel
            bands={bands}
            series={[{ key: "nifty", label: "Nifty 50", color: "var(--color-teal)", points: line }]}
          />
          <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 pt-1 pb-1 text-2xs text-ink-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 rounded bg-teal" aria-hidden="true" />
              Nifty 50 close, last 12 months
            </span>
            {Object.keys(BAND_COLOR)
              .filter((k) => shown.includes(k))
              .map((k) => (
                <span key={k} className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-3 rounded-[2px]" style={{ background: BAND_COLOR[k] }} aria-hidden="true" />
                  {REGIME_LABEL[k] ?? k}
                </span>
              ))}
          </figcaption>
        </figure>
      ) : null}

      <dl className="mt-3 grid grid-cols-2 gap-px border-t border-line bg-line lg:grid-cols-4">
        <Reading
          term={<Term k="trend" />}
          value={score(regime.trendScore)}
          unit="of 100"
          meter={<Meter value={regime.trendScore} tone={meterTone(trendTone(regime.trendScore))} label={`Trend ${score(regime.trendScore)} of 100`} />}
          note={trendNote(regime.trendScore, trendName)}
        />
        <Reading
          term={<Term k="participation">Participation</Term>}
          value={score(regime.breadthScore)}
          unit="of 100"
          meter={<Meter value={regime.breadthScore} tone={meterTone(partTone(regime.breadthScore))} label={`Participation ${score(regime.breadthScore)} of 100`} />}
          note={participationNote(regime.breadthScore, above200)}
        />
        <Reading
          term={<Term k="volatility" />}
          value={VOL_LABEL[regime.volatilityState ?? ""] ?? regime.volatilityState ?? "—"}
          note={
            vix != null ? (
              <>
                <Term k="vix" /> at <span className="num text-ink">{level(vix)}</span>
                {vixPct != null ? <>, lower than on {Math.round(100 - vixPct)}% of the past year&apos;s sessions.</> : "."}
              </>
            ) : (
              "India VIX is not available."
            )
          }
        />
        <Reading
          term={<Term k="leadership" />}
          value={LEAD_LABEL[regime.leadership ?? ""] ?? regime.leadership ?? "—"}
          note={
            lead && lead.largePct != null ? (
              <>
                Last {lead.lookback} sessions: large caps <Signed v={lead.largePct} />, mid <Signed v={lead.midPct} />, small <Signed v={lead.smallPct} />.
              </>
            ) : (
              "The size indices are not available."
            )
          }
        />
      </dl>

      {rules.length ? (
        <details className="group border-t border-line">
          <summary className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-ink-2 transition-colors hover:text-ink sm:px-6">
            <span>
              See the {rules.length} checks behind the mood
              <span className="ml-2 hidden text-ink-3 sm:inline">for the technically minded</span>
            </span>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-180">
              <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </summary>
          <div className="grid gap-x-10 gap-y-5 px-4 pb-5 sm:px-6 lg:grid-cols-2">
            <RuleList title={`Trend, ${trendName}`} rules={r.trend?.rules ?? []} />
            <RuleList title="Participation" rules={r.breadth?.rules ?? []} />
          </div>
        </details>
      ) : null}
    </section>
  );
}

function Signed({ v }: { v: number | null | undefined }) {
  return <span className={`num ${TONE_TEXT[toneOf(v)]}`}>{pct(v, 1)}</span>;
}

function Reading({ term, value, unit, meter, note }: { term: ReactNode; value: string; unit?: string; meter?: ReactNode; note: ReactNode }) {
  return (
    <div className="min-w-0 bg-panel px-4 py-3.5 sm:px-6">
      <dt className="text-xs text-ink-3">{term}</dt>
      <dd className="mt-1 flex items-baseline gap-1.5">
        <span className="figure text-[22px] leading-7 font-semibold text-ink">{value}</span>
        {unit ? <span className="text-xs text-ink-3">{unit}</span> : null}
      </dd>
      {meter ? <dd className="mt-2">{meter}</dd> : null}
      <dd className="mt-2 text-xs leading-[1.15rem] text-ink-2">{note}</dd>
    </div>
  );
}

/** Each rule's reading: for (up), against (down), in between (bar), or not computable (dashed circle). */
function RuleList({ title, rules }: { title: string; rules: Array<{ key: string; label: string; detail: string; points: number | null }> }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-2 text-sm text-ink">{title}</h3>
      <ul className="space-y-2">
        {rules.map((rule) => {
          const p = rule.points;
          const tone: Tone = p == null ? "muted" : p >= 0.67 ? "up" : p <= 0.33 ? "down" : "hold";
          return (
            <li key={rule.key} className="flex gap-2.5 text-xs leading-[1.15rem]">
              <span className={`mt-px shrink-0 ${TONE_TEXT[tone]}`} aria-label={p == null ? "not computable" : tone === "up" ? "reads up" : tone === "down" ? "reads down" : "in between"}>
                {p == null ? "○" : tone === "up" ? "▲" : tone === "down" ? "▼" : "▬"}
              </span>
              <span className="min-w-0">
                <span className="text-ink-2">{rule.label}</span> <span className="num text-ink-3">{rule.detail}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Index levels at the close, the day's change and the last three months. */
/** Index closes with their 3-month line; inside a LiveProvider, the level and the day's change are live during the session. */
export function IndexBoard({ series, session = null }: { series: IndexSeries[]; session?: string | null }) {
  return (
    <ul>
      {series.map((s) => {
        const last = s.points.at(-1);
        const prev = s.points.at(-2);
        const first = s.points[0];
        const day = last && prev ? (last.close / prev.close - 1) * 100 : null;
        const span = last && first ? (last.close / first.close - 1) * 100 : null;
        const isVix = s.name === "India VIX";
        return (
          <li key={s.name} className="flex items-center gap-3 border-t border-line px-4 py-2.5 first:border-t-0 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="text-xs leading-4 text-ink-3">{isVix ? <Term k="vix" /> : s.name}</div>
              <div className="figure text-[17px] leading-6 font-medium text-ink">
                <LiveIndexLevel name={s.name} session={session} close={last?.close ?? null} />
              </div>
            </div>
            <Sparkline width={64} values={s.points.map((p) => p.close)} label={`${s.name}, last ${s.points.length} sessions: ${level(first?.close)} to ${level(last?.close)}`} />
            <div className="w-[88px] shrink-0 text-right whitespace-nowrap">
              <div>
                <LiveIndexDay name={s.name} session={session} day={day} plain={isVix} />
              </div>
              <div className="num text-2xs text-ink-3" title={`Change over the last ${s.points.length} sessions`}>
                {pct(span, 1)} in 3m
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const QUADRANT_CHIP: Record<Tone, string> = {
  up: "text-up bg-up-soft",
  warn: "text-warn bg-warn-soft",
  down: "text-down bg-down-soft",
  hold: "text-ink-2 bg-hold-soft",
  muted: "text-ink-3 bg-raised",
};

/** Sectors ranked against Nifty 50: where they sit in the rotation and how much better or worse they did over 3 months. */
export function SectorList({ rows }: { rows: SectorRow[] }) {
  const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.relative3m ?? 0)));
  return (
    <ul>
      {rows.map((r) => {
        const q = r.quadrant ?? "";
        const rel = r.relative3m;
        const w = rel == null ? 0 : (Math.abs(rel) / maxAbs) * 50;
        const qt = QUADRANT_TONE[q] ?? "muted";
        return (
          <li key={`${r.scheme}-${r.name}`} className="grid grid-cols-[24px_minmax(0,1fr)_96px] items-center gap-x-3 border-t border-line px-4 py-2.5 first:border-t-0 sm:px-5">
            <span className="num text-xs text-ink-3">{r.rank ?? "—"}</span>
            <div className="min-w-0">
              <div className="truncate text-sm text-ink">{r.name.replace(/^Nifty /, "")}</div>
              <span className={`mt-0.5 inline-block rounded px-1.5 text-2xs font-medium ${QUADRANT_CHIP[qt]}`}>{QUADRANT_LABEL[q] ?? (q || "—")}</span>
            </div>
            <div>
              <div className={`num text-right text-sm font-medium ${TONE_TEXT[toneOf(rel)]}`}>{pct(rel, 1)}</div>
              <div className="relative mt-1.5 h-1.5 rounded-full bg-raised" aria-hidden="true">
                <span className="absolute top-0 left-1/2 h-full w-px bg-line-strong" />
                {rel != null ? (
                  <span
                    className={`absolute top-0 h-full rounded-full ${rel >= 0 ? "bg-up" : "bg-down"}`}
                    style={rel >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }}
                  />
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Share of stocks above their 50- and 200-session averages, with today's counts. */
export function BreadthBlock({ points, exchange }: { points: BreadthPoint[]; exchange: ExchangeBreadth | null }) {
  const share = (a: number, n: number) => (n > 0 ? (a / n) * 100 : null);
  const last = points.at(-1);
  const p50 = last ? share(last.above50, last.with50) : null;
  const p200 = last ? share(last.above200, last.with200) : null;
  const ad = exchange && last && exchange.date === last.date ? exchange : null;
  const adv = ad ?? last;
  return (
    <div className="px-4 pb-4 sm:px-5">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-ink-3">
            <span className="inline-block h-0.5 w-3 rounded bg-ma50" aria-hidden="true" />
            Above 50-day average
          </dt>
          <dd className="figure text-[22px] leading-7 font-semibold text-ink">{p50 == null ? "—" : `${p50.toFixed(0)}%`}</dd>
        </div>
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-ink-3">
            <span className="inline-block h-0.5 w-3 rounded bg-ma200" aria-hidden="true" />
            Above 200-day average
          </dt>
          <dd className="figure text-[22px] leading-7 font-semibold text-ink">{p200 == null ? "—" : `${p200.toFixed(0)}%`}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">
            <Term k="high52">52-week highs, lows</Term>
          </dt>
          <dd className="num mt-1 text-[15px] text-ink">
            {last ? (
              <>
                <span className="text-up">{int(last.newHighs)}</span> <span className="text-ink-3">highs,</span> <span className="text-down">{int(last.newLows)}</span>{" "}
                <span className="text-ink-3">lows</span>
              </>
            ) : (
              "—"
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">
            <Term k="advancesDeclines">{ad ? "Up, down (all NSE)" : "Up, down"}</Term>
          </dt>
          <dd className="num mt-1 text-[15px] text-ink">
            {adv ? (
              <>
                <span className="text-up">{int(adv.advances)}</span> <span className="text-ink-3">up,</span> <span className="text-down">{int(adv.declines)}</span>{" "}
                <span className="text-ink-3">down</span>
              </>
            ) : (
              "—"
            )}
          </dd>
        </div>
      </dl>
      <div className="mt-4">
        <LineChart
          ariaLabel="Share of stocks above their 50- and 200-session averages, last six months"
          height={180}
          domain={[0, 100]}
          baseline={50}
          format="percent0"
          series={[
            { key: "p50", label: "50-day", color: "var(--color-ma50)", points: points.map((p) => ({ date: p.date, value: share(p.above50, p.with50) })) },
            { key: "p200", label: "200-day", color: "var(--color-ma200)", points: points.map((p) => ({ date: p.date, value: share(p.above200, p.with200) })) },
          ]}
        />
      </div>
    </div>
  );
}

export interface RiskItem {
  tone: Tone;
  text: string;
}

export function RiskList({ items }: { items: RiskItem[] }) {
  return (
    <ul className="px-4 pb-3 sm:px-5">
      {items.map((it, i) => (
        <li key={i} className="flex gap-3 border-t border-line py-2.5 text-sm leading-[1.4rem] first:border-t-0">
          <RiskIcon tone={it.tone} />
          <span className={it.tone === "down" ? "text-ink" : "text-ink-2"}>{it.text}</span>
        </li>
      ))}
    </ul>
  );
}

function RiskIcon({ tone }: { tone: Tone }) {
  const color = TONE_TEXT[tone];
  if (tone === "down")
    return (
      <svg className={`mt-[3px] shrink-0 ${color}`} width="16" height="16" viewBox="0 0 14 14" aria-label="Serious">
        <path d="M7 1.5 13 12.5H1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="M7 5.5v3.2M7 10.3v.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  if (tone === "warn")
    return (
      <svg className={`mt-[3px] shrink-0 ${color}`} width="16" height="16" viewBox="0 0 14 14" aria-label="Caution">
        <circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M7 4v3.6M7 9.6v.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  return (
    <svg className={`mt-[3px] shrink-0 ${color}`} width="16" height="16" viewBox="0 0 14 14" aria-label="Note">
      <circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M7 6.2v4M7 4v.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** The paper record: what the model's new buys went on to do, played by the backtest's fill rules. */
export function ForwardRecord({ groups }: { groups: OutcomeGroup[] }) {
  const horizons = ["SWING", "POSITIONAL"] as const;
  return (
    <div className="overflow-x-auto px-4 pb-3 sm:px-5">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-ink-3">
            <th className="py-2 font-normal">Holding period</th>
            <th className="py-2 text-right font-normal">Followed</th>
            <th className="py-2 text-right font-normal">Open</th>
            <th className="py-2 text-right font-normal">Closed</th>
            <th className="py-2 text-right font-normal">
              <Term k="expectancy">Average result</Term>
            </th>
          </tr>
        </thead>
        <tbody>
          {horizons.map((h) => {
            const gs = groups.filter((g) => g.horizon === h);
            const n = (s: string[]) => gs.filter((g) => s.includes(g.status)).reduce((a, g) => a + g.n, 0);
            const closed = gs.find((g) => g.status === "CLOSED");
            const tracked = gs.reduce((a, g) => a + g.n, 0);
            return (
              <tr key={h} className="border-t border-line">
                <td className="py-2.5 text-ink">{HORIZON_LABEL[h]}</td>
                <td className="num py-2.5 text-right text-ink">{int(tracked)}</td>
                <td className="num py-2.5 text-right text-ink-2">{int(n(["PENDING", "OPEN"]))}</td>
                <td className="num py-2.5 text-right text-ink-2">{int(closed?.n ?? 0)}</td>
                <td className={`num py-2.5 text-right ${TONE_TEXT[toneOf(closed?.avgNetPct)]}`}>
                  {closed && closed.n >= 30 ? pct(closed.avgNetPct) : <span className="text-ink-3">{closed?.n ? "too few yet" : "none yet"}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

