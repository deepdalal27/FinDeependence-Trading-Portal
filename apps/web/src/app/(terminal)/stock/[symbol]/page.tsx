import type { Metadata, Route } from "next";
import { notFound } from "next/navigation";
import { adjustPriceBars } from "@fd/data/corporate-actions";
import Link from "next/link";
import { CandleChart, type ChartEvent, type ChartPlan } from "@/components/CandleChart";
import { CautionIcon, NavIcon } from "@/components/icons";
import { LiveQuoteStrip } from "@/components/live";
import { StoredFundamentals } from "@/components/company";
import { CorporateActions, NewsList, NewsSource } from "@/components/news";
import { StockScansReader } from "@/components/stockscans";
import { StockTabs } from "@/components/StockTabs";
import { Empty, Panel } from "@/components/Panel";
import { ComponentTable, HistoryTable, HorizonDetail, HorizonSummary, LevelsBlock, OutcomesTable, RiskBlock, RuleBreakdown, ScoreSummary, StockFindings } from "@/components/stock";
import { NoDatabase } from "@/components/states";
import { Info, Term } from "@/components/Term";
import { CAP_LABEL, HORIZON_LABEL, TONE_TEXT, formatDate, formatIstTime, pct, price, toneOf } from "@/lib/format";
import {
  loadBacktestVerdicts,
  loadFundamentalsSource,
  loadNewsStatus,
  loadRegime,
  loadSignalHistory,
  loadStatus,
  loadStockBars,
  loadStockNews,
  loadStockOutcomes,
  loadStockProfile,
  loadStockScore,
  loadStockSignals,
} from "@/lib/server/data";
import type { StockScore } from "@fd/quant";
import type { FundamentalsSource } from "@/lib/server/queries";
import { verdictFor } from "@/lib/verdict";

const BUNDLE_SOURCE: Record<string, string> = {
  STOCKSCANS_MCP: "StockScans, through the owner's login",
  UPSTOX_API: "Upstox's fundamentals API",
  DALALOS_API: "DalalOS, which reads the company's exchange filings",
  NSE_FILINGS: "the company's NSE filings (stored before 9 December 2026)",
};

/** Where the scored results came from, which basis, the latest period and when they were read. */
function fundamentalsSourceLine(f: FundamentalsSource): string {
  const basis = f.basis === "STANDALONE" ? "standalone" : f.basis === "CONSOLIDATED" ? "consolidated" : null;
  const parts = [basis ? `${basis} results` : "results", f.latestPeriod ? `latest period ended ${formatDate(f.latestPeriod)}` : null].filter(Boolean);
  return `From ${BUNDLE_SOURCE[f.source] ?? f.source}: ${parts.join(", ")}; read ${formatIstTime(f.assembledAt, true)}.`;
}

/** What the calls make of the company's results, in words. */
function fundamentalsText(sc: StockScore | null, pending: FundamentalsSource | null): string {
  if (!sc) return "This stock has not been scored yet.";
  const quality = sc.components.fundamentalQuality;
  if (quality.rules.length) {
    const of100 = (v: number | null) => (v == null ? "not assessed" : `${Math.round(v)} of 100`);
    return `Quality ${of100(quality.score)}, valuation ${of100(sc.components.valuation.score)}. Each rule and its reading are under Technicals, in "What the score is made of". A critical red flag blocks every call.`;
  }
  if (pending) return `The company's results were read on ${formatIstTime(pending.assembledAt, true)}, after these scores were worked out. The calls use them from the next daily update (8:47 PM IST on weekdays).`;
  if (quality.note?.startsWith("fundamentals insufficient")) {
    return `The company's reported figures are not enough for a score (${quality.note.replace(/^fundamentals insufficient: /, "")}), so the investment call is insufficient data and no call here rests on fundamentals.`;
  }
  return "The calls here do not use fundamentals yet: this company's results have not been read, so quality and valuation are left out and the investment call is insufficient data.";
}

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
  const [profile, scoreRow, signals, history, outcomes, barsData, verdicts, fundSource, news, newsThrough, regime] = await Promise.all([
    loadStockProfile(symbol),
    loadStockScore(symbol),
    loadStockSignals(symbol),
    loadSignalHistory(symbol, 60),
    loadStockOutcomes(symbol),
    loadStockBars(symbol, 500),
    loadBacktestVerdicts(),
    loadFundamentalsSource(symbol),
    loadStockNews(symbol),
    loadNewsStatus(),
    loadRegime(),
  ]);
  // results stored after the latest scores: the calls take them in at the next daily update
  const fundPending = fundSource && scoreRow && fundSource.assembledAt > scoreRow.computedAt ? fundSource : null;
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
  const actions = barsData?.actions ?? [];
  const asOf = status.session ?? last?.date ?? new Date().toISOString().slice(0, 10);
  const openKey = (signals ?? []).find((s) => s.recommendation !== "INSUFFICIENT_DATA")?.horizon;

  return (
    <div className="space-y-4 lg:space-y-5">
      <header>
        <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-5">
          <div className="min-w-0">
            <h1 className="text-[36px] leading-[42px] text-ink sm:text-[44px] sm:leading-[50px]">{symbol}</h1>
            <p className="mt-0.5 text-[15px] text-ink-2">{profile?.name ?? "Name not in NSE's classification lists"}</p>
            <ul className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
              <li className="rounded-full border border-line-strong bg-raised/60 px-2.5 py-0.5 text-ink-2">{profile?.sector ?? sc?.sector ?? "Sector not known"}</li>
              <li className="rounded-full border border-line-strong bg-raised/60 px-2.5 py-0.5 text-ink-2">
                <Term k="marketCap" bare>
                  {CAP_LABEL[profile?.marketCapCategory ?? sc?.capCategory ?? "UNKNOWN"] ?? "Size unknown"}
                </Term>
              </li>
              {profile?.indices.map((i) => (
                <li key={i} className="rounded-full border border-line px-2.5 py-0.5 text-ink-3">
                  {i}
                </li>
              ))}
              {profile && !profile.listed ? <li className="rounded-full border border-warn/40 bg-warn-soft px-2.5 py-0.5 text-warn">No longer in NSE&apos;s equity list</li> : null}
            </ul>
            {profile?.isin || profile?.listingDate ? (
              <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-0.5 text-2xs text-ink-3">
                {profile?.isin ? <span className="num">ISIN {profile.isin}</span> : null}
                {profile?.listingDate ? <span>Listed {formatDate(profile.listingDate)}</span> : null}
              </p>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href={`/watchlists?add=${encodeURIComponent(symbol)}#add-to-list` as Route} className="btn btn-quiet">
                <NavIcon name="watchlists" size={17} className="text-gold" />
                Add to a watchlist
              </Link>
              <Link href={`/portfolio?symbol=${encodeURIComponent(symbol)}#add-trade` as Route} className="btn btn-quiet">
                <NavIcon name="plus" size={17} className="text-gold" />
                Add a trade
              </Link>
            </div>
          </div>
          <div className="w-full sm:w-[300px] sm:text-right">
            <div className="figure text-[36px] leading-[42px] font-semibold text-ink sm:text-[44px] sm:leading-[50px]">{price(last?.close)}</div>
            <p className="mt-1 flex items-baseline gap-2 text-sm sm:justify-end">
              <span className={`num font-semibold ${TONE_TEXT[toneOf(change)]}`}>{change == null ? "—" : `${change > 0 ? "▲" : change < 0 ? "▼" : ""} ${pct(change)}`}</span>
              <span className="text-ink-3">on the day</span>
            </p>
            <p className="mt-0.5 text-xs text-ink-3">
              <Term k="endOfDay">Close of {formatDate(last?.date, { weekday: true, year: false })}</Term>, not live
            </p>
            {pos != null && lo != null && hi != null && last ? <RangeBar lo={lo} hi={hi} close={last.close} pos={pos} /> : null}
          </div>
        </div>
      </header>

      <LiveQuoteStrip
        symbol={symbol}
        session={last?.date ?? null}
        plans={plans.map((p) => ({ label: p.label, levels: { stop: p.stop, entryLow: p.entryLow, entryHigh: p.entryHigh, target1: p.target1, target2: p.target2 } }))}
      />

      {stale ? (
        <p role="note" className="flex gap-2.5 rounded-panel border border-down/35 bg-down-soft px-4 py-3 text-sm text-down">
          <CautionIcon className="mt-[3px]" />
          <span>
            This stock has no close on the latest session ({formatDate(scoreRow!.date)}); its last close is {formatDate(scoreRow!.barDate)}. Its calls are insufficient data
            until it trades again.
          </span>
        </p>
      ) : null}

      <StockFindings score={sc} regime={regime ?? null} actions={actions} news={news ?? []} newsThrough={newsThrough ?? null} asOf={asOf} hasResults={fundSource != null} />

      <div className="grid gap-4 lg:grid-cols-12 lg:gap-5">
        <Panel
          className="order-2 lg:order-1 lg:col-span-8"
          title="Price chart"
          info={<Info k="adjusted" />}
          lede="Daily candles with volume underneath and the 20-, 50- and 200-day averages. Hollow candles closed up, filled ones down."
          source={`NSE end-of-day bhavcopy (EQ series), last ${bars.length} sessions; stored unadjusted and adjusted on read. Not live: the last candle is the close of ${formatDate(last?.date)}.`}
        >
          <CandleChart bars={bars} plans={plans} events={events} />
        </Panel>
        <Panel
          className="order-1 lg:order-2 lg:col-span-4"
          title="Calls"
          info={<Info k="call" />}
          lede="One call for each holding period. Pick one for its plan and the reasons."
          source={
            scoreRow
              ? `End-of-day analysis of ${formatDate(scoreRow.date)}, computed ${formatIstTime(scoreRow.computedAt, true)}. Confidence is how much of the evidence agrees, not a probability of profit.`
              : undefined
          }
        >
          {signals?.length ? signals.map((s) => <HorizonSummary key={s.horizon} row={s} verdict={verdict(s.horizon)} />) : <Empty>No calls for this stock yet.</Empty>}
          <p className="border-t border-line px-4 py-3 text-xs sm:px-5">
            <Link href="/guide#calls" className="link text-ink-2">
              What each call means
            </Link>
          </p>
        </Panel>
      </div>

      <StockTabs
        tabs={[
          {
            id: "calls",
            label: "Calls",
            content: signals?.length ? (
              signals.map((s) => <HorizonDetail key={s.horizon} row={s} verdict={verdict(s.horizon)} open={s.horizon === openKey} />)
            ) : (
              <Panel title="Calls">
                <Empty>No calls for this stock yet.</Empty>
              </Panel>
            ),
          },
          {
            id: "technicals",
            label: "Technicals",
            content: sc ? (
              <div className="grid gap-4 lg:grid-cols-12 lg:gap-5">
                <Panel
                  className="lg:col-span-7"
                  title="What the score is made of"
                  info={<Info k="score" />}
                  lede="Eight readings, each scored 0 to 100. Each holding period weighs them differently to make its score."
                  source="Each reading comes from its rules, listed below; a reading without enough data is left out and the rest are reweighted."
                >
                  <ScoreSummary score={sc} />
                  <ComponentTable score={sc} />
                  <details className="group/rules border-t border-line">
                    <summary className="flex list-none items-center justify-between gap-3 px-4 py-3 text-sm text-ink-2 transition-colors hover:text-ink sm:px-5">
                      Every rule and its reading
                      <svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true" className="shrink-0 transition-transform group-open/rules:rotate-180">
                        <path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </summary>
                    <RuleBreakdown score={sc} />
                  </details>
                </Panel>
                <Panel className="lg:col-span-5" title="Risk" lede="How much this stock moves, and the checks that can block any call." source="From the last year of adjusted daily prices; liquidity from the value traded; adverse news from the headlines read.">
                  <RiskBlock score={sc} />
                </Panel>
                <Panel className="lg:col-span-12" title="Levels and returns" lede="Where the price sits among its supports, resistances and averages, and how it has done against the market.">
                  <LevelsBlock score={sc} />
                </Panel>
              </div>
            ) : (
              <Panel title="Technicals">
                <Empty>This stock has not been scored yet.</Empty>
              </Panel>
            ),
          },
          {
            id: "fundamentals",
            label: "Fundamentals",
            content: (
              <>
                <Panel title="How the results are scored" lede="Company results, debt, cash flow and valuation, as the calls use them." source={fundSource ? fundamentalsSourceLine(fundSource) : undefined}>
                  <p className="max-w-[78ch] px-4 pb-5 text-sm leading-6 text-ink-2 sm:px-5">{fundamentalsText(sc, fundPending)}</p>
                </Panel>
                <Panel className="owner-only" title="Company figures" lede="Growth, margins, returns, debt, cash flow, shareholding and valuation, with any warning signs first.">
                  <StoredFundamentals symbol={symbol} />
                </Panel>
                <details id="stockscans" className="owner-only panel scroll-mt-20">
                  <summary className="cursor-pointer px-4 py-3 text-sm text-ink-2 hover:text-ink sm:px-5">Read this company from StockScans now</summary>
                  <div className="pt-1">
                    <StockScansReader symbol={symbol} />
                  </div>
                  <p className="border-t border-line px-4 py-2.5 text-2xs text-ink-3 sm:px-5">
                    Through your own StockScans login (
                    <Link href="/settings#stockscans" className="link">
                      Settings
                    </Link>
                    ), read when you press the button and not saved. Data can be restated or wrong at source.
                  </p>
                </details>
              </>
            ),
          },
          {
            id: "actions",
            label: "Corporate actions",
            count: actions.length,
            content: (
              <Panel
                title="Corporate actions"
                lede="Dividends, bonus issues, splits, rights, demergers and buybacks by ex-date, newest first."
                source={`NSE's bhavcopy feed, last five years at most; refreshed weekly. It lists an action once its ex-date is known to NSE's feed, so one just announced can be missing.`}
              >
                {actions.length ? <CorporateActions actions={actions} close={last?.close ?? null} asOf={asOf} /> : <Empty>No corporate action is stored for this stock.</Empty>}
              </Panel>
            ),
          },
          {
            id: "news",
            label: "News",
            count: news?.length,
            content: (
              <Panel title="News" lede="Headlines of the last 90 days that name this company, newest first." source={<NewsSource through={newsThrough} />}>
                {news?.length ? (
                  <NewsList items={news} />
                ) : (
                  <Empty>{newsThrough ? "No headline read so far names this company." : "No headlines have been loaded yet: the next daily update brings them."}</Empty>
                )}
              </Panel>
            ),
          },
          {
            id: "history",
            label: "History",
            content: (
              <>
                <Panel
                  title="Signal history"
                  info={<Info k="call" />}
                  aside={history?.length ? `${history.length} change${history.length === 1 ? "" : "s"}` : undefined}
                  lede="Every change of call for this stock, newest first, with what changed."
                  source="The signal log keeps every change of call, first calls included."
                >
                  {history?.length ? <HistoryTable rows={history} /> : <Empty>No calls logged for this stock yet.</Empty>}
                </Panel>
                {outcomes?.length ? (
                  <Panel title="Paper record" info={<Info k="paperRecord" />} lede="What this stock's buy calls went on to do, followed on paper." source="With the backtest's fill rules and costs.">
                    <OutcomesTable rows={outcomes} />
                  </Panel>
                ) : null}
              </>
            ),
          },
        ]}
      />
    </div>
  );
}

/** Where the last close sits in the past year's range, and how far it is from the high. */
function RangeBar({ lo, hi, close, pos }: { lo: number; hi: number; close: number; pos: number }) {
  const p = Math.max(0, Math.min(100, pos));
  const fromHigh = (1 - close / hi) * 100;
  return (
    <div className="mt-4 text-left">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <Term k="high52" className="text-ink-3">
          52-week range
        </Term>
        <span className="num text-ink-2">{fromHigh < 0.05 ? "At its 52-week high" : `${fromHigh.toFixed(1)}% below the high`}</span>
      </div>
      <div className="relative mt-2.5 h-1.5 rounded-full bg-raised" role="img" aria-label={`52-week range ${price(lo)} to ${price(hi)}; the close is ${Math.round(p)}% of the way up`}>
        <span className="absolute inset-y-0 left-0 rounded-full bg-teal/30" style={{ width: `${p}%` }} />
        <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg bg-teal" style={{ left: `${p}%` }} />
      </div>
      <div className="num mt-1.5 flex justify-between text-2xs text-ink-3">
        <span>Low {price(lo)}</span>
        <span>High {price(hi)}</span>
      </div>
    </div>
  );
}
