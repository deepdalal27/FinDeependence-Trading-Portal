import type { BreadthPoint, ExchangeBreadth, IndexSeries, OutcomeGroup, RegimeNow, RegimePoint, SectorRow } from "@/lib/server/queries";
import {
  HORIZON_LABEL,
  QUADRANT_LABEL,
  QUADRANT_TONE,
  REGIME_LABEL,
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
import { LineChart } from "./LineChart";
import { RegimeStrip } from "./RegimeStrip";
import { Sparkline } from "./Sparkline";

const VOL_LABEL: Record<string, string> = { CALM: "Calm", NORMAL: "Normal", ELEVATED: "Elevated", EXTREME: "Extreme" };
const LEAD_LABEL: Record<string, string> = { BROAD: "Broad", LARGE_CAP_LED: "Large caps lead", MIXED: "Mixed" };

const arrow = (v: number | null | undefined) => (v == null || v === 0 ? "" : v > 0 ? "▲ " : "▼ ");

/** The headline: what kind of market this is, how long it has been, and the four readings behind it. */
export function RegimeHero({ regime, history }: { regime: RegimeNow; history: RegimePoint[] }) {
  const r = regime.report;
  const tone: Tone = REGIME_TONE[regime.label] ?? "muted";
  const vix = r.volatility?.vix;
  const lead = r.leadership;
  return (
    <section className="panel p-4 lg:p-5" aria-labelledby="regime-title">
      <p className="text-sm text-ink-3">Market regime, Nifty 50, end of day {formatDate(regime.date)}</p>
      <div className="mt-1 flex flex-wrap items-end gap-x-6 gap-y-2">
        <h1 id="regime-title" className={`text-[40px] leading-[44px] sm:text-[48px] sm:leading-[52px] ${TONE_TEXT[tone]}`}>
          {REGIME_LABEL[regime.label] ?? regime.label}
        </h1>
        <p className="pb-1.5 text-ink-2">
          <span className="num text-2xl text-ink">{score(regime.score)}</span>
          <span className="text-ink-3"> of 100</span>
          {regime.since ? (
            <span className="ml-3 text-sm">
              for <span className="num text-ink">{regime.sessionsInRegime}</span> sessions, since {formatDate(regime.since)}
            </span>
          ) : null}
        </p>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Reading label="Trend" value={score(regime.trendScore)} note="of 100, six rules on Nifty 50" />
        <Reading label="Breadth" value={score(regime.breadthScore)} note="of 100, share of stocks taking part" />
        <Reading
          label="Volatility"
          value={VOL_LABEL[regime.volatilityState ?? ""] ?? regime.volatilityState ?? "—"}
          note={vix != null ? `India VIX ${level(vix)}${r.volatility.vixPercentile != null ? `, ${Math.round(r.volatility.vixPercentile)}th percentile of a year` : ""}` : "India VIX not available"}
        />
        <Reading
          label="Leadership"
          value={LEAD_LABEL[regime.leadership ?? ""] ?? regime.leadership ?? "—"}
          note={
            lead && lead.largePct != null
              ? `${lead.lookback} sessions: large ${pct(lead.largePct, 1)}, mid ${pct(lead.midPct, 1)}, small ${pct(lead.smallPct, 1)}`
              : "size indices not available"
          }
        />
      </dl>
      <div className="mt-5">
        <RegimeStrip points={history} />
      </div>
      <div className="mt-4 hidden gap-x-8 lg:grid lg:grid-cols-2">
        <RuleList title={`Trend, ${r.trend?.name ?? "Nifty 50"}`} rules={r.trend?.rules ?? []} />
        <RuleList title="Breadth" rules={r.breadth?.rules ?? []} />
      </div>
      <details className="mt-3 lg:hidden">
        <summary className="cursor-pointer text-sm text-ink-2">The rules behind it</summary>
        <div className="mt-2 space-y-3">
          <RuleList title={`Trend, ${r.trend?.name ?? "Nifty 50"}`} rules={r.trend?.rules ?? []} />
          <RuleList title="Breadth" rules={r.breadth?.rules ?? []} />
        </div>
      </details>
    </section>
  );
}

/** Each rule's reading: bullish (up), bearish (down), in between (bar), or not computable (dashed). */
function RuleList({ title, rules }: { title: string; rules: Array<{ key: string; label: string; detail: string; points: number | null }> }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-1 text-xs font-normal text-ink-3">{title}</h3>
      <ul className="space-y-1">
        {rules.map((rule) => {
          const p = rule.points;
          const tone: Tone = p == null ? "muted" : p >= 0.67 ? "up" : p <= 0.33 ? "down" : "hold";
          return (
            <li key={rule.key} className="flex gap-2 text-xs leading-4">
              <span className={`mt-0.5 shrink-0 ${TONE_TEXT[tone]}`} aria-label={p == null ? "not computable" : tone === "up" ? "bullish" : tone === "down" ? "bearish" : "neutral"}>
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

function Reading({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="num text-xl leading-7 text-ink">{value}</dd>
      <dd className="text-2xs text-ink-3">{note}</dd>
    </div>
  );
}

/** Index levels at the close, the day's change and the last three months. */
export function IndexBoard({ series }: { series: IndexSeries[] }) {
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
          <li key={s.name} className="flex items-center gap-3 border-t border-line px-4 py-2 first:border-t-0">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm text-ink-2">{s.name}</div>
              <div className="num text-[17px] leading-6 text-ink">{level(last?.close)}</div>
            </div>
            <Sparkline
              values={s.points.map((p) => p.close)}
              label={`${s.name}, last ${s.points.length} sessions: ${level(first?.close)} to ${level(last?.close)}`}
            />
            <div className="w-[76px] shrink-0 text-right">
              <div className={`num text-sm ${isVix ? "text-ink-2" : TONE_TEXT[toneOf(day)]}`}>
                {arrow(day)}
                {pct(day)}
              </div>
              <div className="num text-2xs text-ink-3" title={`Change over the last ${s.points.length} sessions`}>
                {pct(span, 1)} 3m
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Sectors ranked against Nifty 50: where they sit in the rotation and how much better or worse they did over 3 months. */
export function SectorList({ rows }: { rows: SectorRow[] }) {
  const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.relative3m ?? 0)));
  return (
    <ul>
      {rows.map((r) => {
        const q = r.quadrant ?? "";
        const rel = r.relative3m;
        const w = rel == null ? 0 : (Math.abs(rel) / maxAbs) * 50;
        return (
          <li key={`${r.scheme}-${r.name}`} className="grid grid-cols-[22px_minmax(0,1fr)_88px] items-center gap-x-2 border-t border-line px-4 py-2 first:border-t-0">
            <span className="num text-xs text-ink-3">{r.rank ?? "—"}</span>
            <div className="min-w-0">
              <div className="truncate text-sm text-ink">{r.name.replace(/^Nifty /, "")}</div>
              <div className={`text-2xs ${TONE_TEXT[QUADRANT_TONE[q] ?? "muted"]}`}>{QUADRANT_LABEL[q] ?? (q || "—")}</div>
            </div>
            <div>
              <div className={`num text-right text-sm ${TONE_TEXT[toneOf(rel)]}`}>{pct(rel, 1)}</div>
              <div className="relative mt-1 h-1.5 rounded-sm bg-raised" aria-hidden="true">
                <span className="absolute top-0 left-1/2 h-full w-px bg-line-strong" />
                {rel != null ? (
                  <span
                    className={`absolute top-0 h-full rounded-sm ${rel >= 0 ? "bg-up" : "bg-down"}`}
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
  return (
    <div className="px-4 pb-3">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-ink-3">
            <span className="inline-block h-0.5 w-3 bg-ma50" aria-hidden="true" />
            Above 50-day average
          </dt>
          <dd className="num text-lg text-ink">{p50 == null ? "—" : `${p50.toFixed(0)}%`}</dd>
        </div>
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-ink-3">
            <span className="inline-block h-0.5 w-3 bg-ma200" aria-hidden="true" />
            Above 200-day average
          </dt>
          <dd className="num text-lg text-ink">{p200 == null ? "—" : `${p200.toFixed(0)}%`}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">52-week highs and lows</dt>
          <dd className="num text-ink">
            {last ? (
              <>
                <span>{int(last.newHighs)}</span> <span className="text-ink-3">highs</span> <span>{int(last.newLows)}</span>{" "}
                <span className="text-ink-3">lows</span>
              </>
            ) : (
              "—"
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">{ad ? "Advances and declines (NSE)" : "Advances and declines"}</dt>
          <dd className="num text-ink">
            {ad ? (
              <>
                {int(ad.advances)} <span className="text-ink-3">up</span> {int(ad.declines)} <span className="text-ink-3">down</span>
              </>
            ) : last ? (
              <>
                {int(last.advances)} <span className="text-ink-3">up</span> {int(last.declines)} <span className="text-ink-3">down</span>
              </>
            ) : (
              "—"
            )}
          </dd>
        </div>
      </dl>
      <div className="mt-3">
        <LineChart
          ariaLabel="Share of stocks above their 50- and 200-session averages, last six months"
          height={170}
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
    <ul className="px-4 pb-3">
      {items.map((it, i) => (
        <li key={i} className="flex gap-2.5 border-t border-line py-2 text-sm first:border-t-0">
          <RiskIcon tone={it.tone} />
          <span className="text-ink-2">{it.text}</span>
        </li>
      ))}
    </ul>
  );
}

function RiskIcon({ tone }: { tone: Tone }) {
  const color = TONE_TEXT[tone];
  if (tone === "down")
    return (
      <svg className={`mt-0.5 shrink-0 ${color}`} width="14" height="14" viewBox="0 0 14 14" aria-label="Serious">
        <path d="M7 1.5 13 12.5H1z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M7 5.5v3.2M7 10.3v.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  if (tone === "warn")
    return (
      <svg className={`mt-0.5 shrink-0 ${color}`} width="14" height="14" viewBox="0 0 14 14" aria-label="Caution">
        <circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M7 4v3.6M7 9.6v.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  return (
    <svg className={`mt-0.5 shrink-0 ${color}`} width="14" height="14" viewBox="0 0 14 14" aria-label="Note">
      <circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7 6.2v4M7 4v.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** The paper record: what the model's new buys went on to do, played by the backtest's fill rules. */
export function ForwardRecord({ groups }: { groups: OutcomeGroup[] }) {
  const horizons = ["SWING", "POSITIONAL"] as const;
  return (
    <div className="overflow-x-auto px-4 pb-3">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-ink-3">
            <th className="py-1.5 font-normal">Horizon</th>
            <th className="py-1.5 text-right font-normal">Tracked</th>
            <th className="py-1.5 text-right font-normal">Open</th>
            <th className="py-1.5 text-right font-normal">Closed</th>
            <th className="py-1.5 text-right font-normal">Mean net</th>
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
                <td className="py-2 text-ink">{HORIZON_LABEL[h]}</td>
                <td className="num py-2 text-right text-ink">{int(tracked)}</td>
                <td className="num py-2 text-right text-ink-2">{int(n(["PENDING", "OPEN"]))}</td>
                <td className="num py-2 text-right text-ink-2">{int(closed?.n ?? 0)}</td>
                <td className={`num py-2 text-right ${TONE_TEXT[toneOf(closed?.avgNetPct)]}`}>
                  {closed && closed.n >= 30 ? pct(closed.avgNetPct) : <span className="text-ink-3">{closed?.n ? "too few" : "—"}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
