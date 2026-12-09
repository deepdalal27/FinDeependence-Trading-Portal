import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { adjustPriceBars } from "@fd/data/corporate-actions";
import { CandleChart, type ChartEvent, type ChartPlan } from "@/components/CandleChart";
import { Empty, Panel } from "@/components/Panel";
import { ComponentTable, HistoryTable, HorizonDetail, HorizonSummary, LevelsBlock, OutcomesTable, RiskBlock, RuleBreakdown } from "@/components/stock";
import { NoDatabase } from "@/components/states";
import { CAP_LABEL, HORIZON_LABEL, TONE_TEXT, formatDate, formatIstTime, pct, price, toneOf } from "@/lib/format";
import {
  loadBacktestVerdicts,
  loadSignalHistory,
  loadStatus,
  loadStockBars,
  loadStockOutcomes,
  loadStockProfile,
  loadStockScore,
  loadStockSignals,
} from "@/lib/server/data";
import { verdictFor } from "@/lib/verdict";

export const revalidate = 3600;
export const dynamicParams = true;

/** Stock pages are built on first visit and then cached like the rest (the universe is ~3,000 stocks). */
export async function generateStaticParams() {
  return [];
}

const SYMBOL = /^[A-Z0-9][A-Z0-9&_.-]{0,19}$/;

function parseSymbol(raw: string): string | null {
  let s: string;
  try {
    s = decodeURIComponent(raw).trim().toUpperCase();
  } catch {
    return null;
  }
  return SYMBOL.test(s) ? s : null;
}

export async function generateMetadata({ params }: PageProps<"/stock/[symbol]">): Promise<Metadata> {
  const symbol = parseSymbol((await params).symbol);
  return { title: symbol ?? "Stock" };
}

export default async function StockPage({ params }: PageProps<"/stock/[symbol]">) {
  const symbol = parseSymbol((await params).symbol);
  if (!symbol) notFound();
  const status = await loadStatus();
  if (!status) return <NoDatabase />;
  const [profile, scoreRow, signals, history, outcomes, barsData, verdicts] = await Promise.all([
    loadStockProfile(symbol),
    loadStockScore(symbol),
    loadStockSignals(symbol),
    loadSignalHistory(symbol, 60),
    loadStockOutcomes(symbol),
    loadStockBars(symbol, 500),
    loadBacktestVerdicts(),
  ]);
  if (!profile && !scoreRow && !barsData?.bars.length) notFound();

  const sc = scoreRow?.detail ?? null;
  const scaling = (barsData?.actions ?? []).filter((a) => (a.actionType === "SPLIT" || a.actionType === "BONUS") && a.adjustmentFactor > 0 && a.adjustmentFactor !== 1);
  const adjusted = adjustPriceBars(barsData?.bars ?? [], scaling);
  const firstBar = adjusted[0]?.date ?? null;
  const events: ChartEvent[] = (barsData?.actions ?? [])
    .filter((a) => firstBar != null && a.exDate >= firstBar && (scaling.includes(a) || a.actionType === "DEMERGER" || a.actionType === "RIGHTS"))
    .map((a) => ({
      time: a.exDate,
      text: scaling.includes(a) ? (a.actionType === "SPLIT" ? "Split" : "Bonus") : a.actionType === "DEMERGER" ? "Demerger, not adjusted" : "Rights, not adjusted",
      unadjusted: !scaling.includes(a),
    }))
    .filter((e) => adjusted.some((b) => b.date === e.time));
  const bars = adjusted.map((b) => ({ time: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));

  const plans: ChartPlan[] = (signals ?? [])
    .filter((s) => s.detail.plan)
    .map((s) => ({
      key: s.horizon,
      label: HORIZON_LABEL[s.horizon],
      stop: s.detail.plan!.stop,
      entryLow: s.detail.plan!.entryType === "HOLDING" ? null : s.detail.plan!.entryLow,
      entryHigh: s.detail.plan!.entryType === "HOLDING" ? null : s.detail.plan!.entryHigh,
      target1: s.detail.plan!.target1,
      target2: s.detail.plan!.target2,
    }));

  const last = adjusted.at(-1);
  const prev = adjusted.at(-2);
  const change = last && prev ? (last.close / prev.close - 1) * 100 : null;
  const stale = scoreRow && scoreRow.barDate !== scoreRow.date;
  const verdict = (h: string) => (h === "INVESTMENT" ? null : verdictFor(verdicts?.find((v) => v.horizon === h)));
  const lo = sc?.levels.low52 ?? null;
  const hi = sc?.levels.high52 ?? null;
  const pos = last && lo != null && hi != null && hi > lo ? ((last.close - lo) / (hi - lo)) * 100 : null;
  const openKey = (signals ?? []).find((s) => s.recommendation !== "INSUFFICIENT_DATA")?.horizon;

  return (
    <div className="space-y-3 lg:space-y-4">
      <header className="panel flex flex-wrap items-end justify-between gap-4 p-4 lg:p-5">
        <div className="min-w-0">
          <h1 className="text-[34px] leading-9 text-ink">{symbol}</h1>
          <p className="mt-1 text-ink-2">{profile?.name ?? "Name not in the classification lists"}</p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
            <span>{profile?.sector ?? sc?.sector ?? "Sector not known"}</span>
            <span>{CAP_LABEL[profile?.marketCapCategory ?? sc?.capCategory ?? "UNKNOWN"] ?? "Size unknown"}</span>
            {profile?.isin ? <span className="num">ISIN {profile.isin}</span> : null}
            {profile?.listingDate ? <span>Listed {formatDate(profile.listingDate)}</span> : null}
            {profile && !profile.listed ? <span className="text-warn">No longer in NSE&apos;s equity list</span> : null}
          </div>
          {profile?.indices.length ? (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {profile.indices.map((i) => (
                <li key={i} className="rounded border border-line px-1.5 py-0.5 text-2xs text-ink-3">
                  {i}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="text-right">
          <div className="num text-[30px] leading-9 text-ink">{price(last?.close)}</div>
          <div className={`num text-sm ${TONE_TEXT[toneOf(change)]}`}>
            {change == null ? "—" : `${change > 0 ? "▲" : change < 0 ? "▼" : ""} ${pct(change)}`}
            <span className="ml-2 text-ink-3">close {formatDate(last?.date)}</span>
          </div>
          {pos != null ? (
            <div className="mt-2 w-56 max-w-full">
              <div className="relative h-1.5 rounded-sm bg-raised" role="img" aria-label={`52-week range ${price(lo)} to ${price(hi)}; the close is ${Math.round(pos)}% of the way up`}>
                <span className="absolute -top-1 h-3.5 w-0.5 bg-ink" style={{ left: `calc(${Math.max(0, Math.min(100, pos))}% - 1px)` }} />
              </div>
              <div className="num mt-1 flex justify-between text-2xs text-ink-3">
                <span>{price(lo)}</span>
                <span>52 weeks</span>
                <span>{price(hi)}</span>
              </div>
            </div>
          ) : null}
        </div>
      </header>

      {stale ? (
        <p role="note" className="rounded border border-down/40 bg-down-soft px-4 py-2 text-sm text-down">
          This stock has no close on the latest session ({formatDate(scoreRow!.date)}); its last close is {formatDate(scoreRow!.barDate)}. Calls are insufficient data until it trades.
        </p>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-12 lg:gap-4">
        <Panel
          className="lg:col-span-8"
          title="Price"
          aside="Daily, adjusted for splits and bonuses"
          source={`NSE end-of-day bhavcopy (EQ series), last ${bars.length} sessions; stored unadjusted and adjusted on read. Not live: the last bar is the close of ${formatDate(last?.date)}.`}
        >
          <CandleChart bars={bars} plans={plans} events={events} />
        </Panel>
        <Panel
          className="lg:col-span-4"
          title="Calls"
          source={
            scoreRow
              ? `End-of-day analysis of ${formatDate(scoreRow.date)}, computed ${formatIstTime(scoreRow.computedAt, true)}. Confidence is how much of the evidence agrees, not a probability of profit.`
              : undefined
          }
        >
          {signals?.length ? signals.map((s) => <HorizonSummary key={s.horizon} row={s} verdict={verdict(s.horizon)} />) : <Empty>No signals for this stock yet.</Empty>}
        </Panel>
      </div>

      {signals?.map((s) => <HorizonDetail key={s.horizon} row={s} verdict={verdict(s.horizon)} open={s.horizon === openKey} />)}

      {sc ? (
        <div className="grid gap-3 lg:grid-cols-12 lg:gap-4">
          <Panel className="lg:col-span-7" title="What the score is made of" source="Each component is 0 to 100 from its rules; the composite weighs the components available for the horizon.">
            <ComponentTable score={sc} />
            <details className="border-t border-line">
              <summary className="cursor-pointer px-4 py-2.5 text-sm text-ink-2">Every rule and its reading</summary>
              <RuleBreakdown score={sc} />
            </details>
          </Panel>
          <Panel className="lg:col-span-5" title="Risk" source="From the last year of adjusted daily bars. Liquidity from traded value.">
            <RiskBlock score={sc} />
          </Panel>
          <Panel className="lg:col-span-7" title="Levels and returns" source="Supports and resistances are clustered swing points with at least two touches in a year.">
            <LevelsBlock score={sc} />
          </Panel>
          <Panel className="lg:col-span-5" title="Fundamentals" source="From the company's results, shareholding and pledge filings with NSE (consolidated where it files them).">
            <p className="px-4 pb-4 text-sm text-ink-2">
              {sc.components.fundamentalQuality.rules.length
                ? "Quality and valuation are scored from the company's filings: each rule and its reading are under \"What the score is made of\". A critical red flag blocks every call."
                : sc.components.fundamentalQuality.note?.startsWith("fundamentals insufficient")
                  ? `The filings read so far are not enough for a score (${sc.components.fundamentalQuality.note.replace(/^fundamentals insufficient: /, "")}), so the investment call is insufficient data and no call here rests on fundamentals.`
                  : "This company's results filings have not been read yet, so quality and valuation are left out, the investment call is insufficient data, and no call here rests on fundamentals."}
            </p>
          </Panel>
        </div>
      ) : null}

      <Panel title="Signal history" aside={history?.length ? `${history.length} changes` : undefined} source="The signal log keeps every change of call; first calls included.">
        {history?.length ? <HistoryTable rows={history} /> : <Empty>No calls logged for this stock yet.</Empty>}
      </Panel>

      {outcomes?.length ? (
        <Panel title="Paper record" source="What this stock's new buys went on to do, with the backtest's fill rules and costs.">
          <OutcomesTable rows={outcomes} />
        </Panel>
      ) : null}
    </div>
  );
}
