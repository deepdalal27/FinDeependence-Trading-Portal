import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  CountTable,
  EXIT_LABEL,
  EquityCharts,
  IntervalTable,
  NO_ENTRY_LABEL,
  PortfolioFacts,
  PortfolioTable,
  TradeFigures,
  YearTable,
  statRows,
} from "@/components/backtest";
import { CautionIcon, NavIcon } from "@/components/icons";
import { Empty, Panel } from "@/components/Panel";
import { Info } from "@/components/Term";
import { foldLabel } from "@/lib/backtest";
import { NoDatabase } from "@/components/states";
import { CAP_LABEL, HORIZON_LABEL, HORIZON_SPAN, REC_LABEL, REGIME_LABEL, formatDate, formatIstTime, int, pct } from "@/lib/format";
import { loadBacktestCurve, loadBacktestRun, loadBacktestYearEnds } from "@/lib/server/data";
import type { BacktestRunDetail } from "@/lib/server/queries";
import { verdictFor } from "@/lib/verdict";
import type { Recommendation } from "@fd/quant";

export const revalidate = 3600;
export const dynamicParams = true;

/** Run pages are built on first visit and cached; runs never change once stored. */
export async function generateStaticParams() {
  return [];
}

const REPO = "https://github.com/deepdalal27/FinDeependence-Trading-Portal";
const ENTRY: Record<string, string> = { BREAKOUT: "Breakout", PULLBACK: "Pullback" };

const parseId = (raw: string) => (/^\d{1,9}$/.test(raw) ? Number(raw) : null);

export async function generateMetadata({ params }: PageProps<"/backtests/[id]">): Promise<Metadata> {
  const { id } = await params;
  const n = parseId(id);
  const run = n == null ? null : await loadBacktestRun(n);
  return { title: run ? `${HORIZON_LABEL[run.horizon]} backtest ${run.id}` : "Backtest" };
}

function universeText(run: BacktestRunDetail): string {
  const u = run.summary.universe;
  const per = run.summary.stocksPerSession == null ? "" : `, about ${int(run.summary.stocksPerSession)} a session`;
  return u.kind === "ARCHIVE"
    ? `every equity share that traded on NSE each session, from NSE's daily archive: ${int(u.stocks)} stocks${per}, ${int(u.stoppedTrading)} of which stopped trading during the period`
    : `the stocks in the database, which are today's listed stocks (${int(u.stocks)}${per}); stocks delisted during the period are missing, which flatters the results`;
}

const costRows = (c: BacktestRunDetail["summary"]["costs"]): Array<[string, string]> => [
  ["Brokerage", `₹${c.brokeragePerOrder} an order${c.brokeragePctCap != null ? `, at most ${c.brokeragePctCap}% of its value` : ""}`],
  ["Securities transaction tax", `${c.sttPct}% on each side`],
  ["Exchange charges", `${c.exchangePct}% on each side`],
  ["SEBI fee", `${c.sebiPct}% on each side`],
  ["Stamp duty", `${c.stampBuyPct}% on purchases`],
  ["GST", `${c.gstPct}% on brokerage, exchange charges and SEBI fee`],
  ["Depository charge", `₹${c.dpPerSell} a stock on each day with a sale`],
  ["Slippage", `${c.slippagePct}% of the price on every fill at the market`],
];

export default async function BacktestRunPage({ params }: PageProps<"/backtests/[id]">) {
  const { id: raw } = await params;
  const id = parseId(raw);
  if (id == null) notFound();
  const [run, curve, years] = await Promise.all([loadBacktestRun(id), loadBacktestCurve(id, 640), loadBacktestYearEnds(id)]);
  if (run === null && curve === null) return <NoDatabase />;
  if (!run) notFound();

  const s = run.summary;
  const verdict = verdictFor({
    id: run.id,
    horizon: run.horizon,
    fromDate: run.fromDate,
    toDate: run.toDate,
    universe: run.universe,
    trades: s.overall.trades,
    expectancyPct: s.overall.expectancyPct,
    expectancyLowPct: s.overall.expectancyLowPct,
    expectancyHighPct: s.overall.expectancyHighPct,
    winRate: s.overall.winRate,
    profitFactor: s.overall.profitFactor,
    cagrPct: s.portfolio.stats?.cagrPct ?? null,
    maxDrawdownPct: s.portfolio.stats?.maxDrawdownPct ?? null,
    benchmarkCagrPct: s.benchmark?.cagrPct ?? null,
    createdAt: run.createdAt,
  });
  const rules = (run.rules ?? {}) as Partial<Record<"fillWindow" | "breakoutWindow" | "timeStopSessions" | "maxHoldSessions" | "partialAtTarget1", number>>;
  const noEntryTotal = Object.values(s.noEntry).reduce((a, n) => a + n, 0);
  const dl = s.delisted;
  const folds = s.byFold.map((f) => ({
    key: f.from,
    label: foldLabel(f.from, f.to),
    title: `Signals from ${formatDate(f.from)} to ${formatDate(f.to)}`,
    trades: f.stats.trades,
    winRate: f.stats.winRate,
    value: f.stats.expectancyPct,
    low: f.stats.expectancyLowPct,
    high: f.stats.expectancyHighPct,
  }));
  const calibration = s.calibration
    .filter((c) => c.n > 0)
    .map((c) => ({ key: String(c.from), label: `${c.from}–${c.to}`, trades: c.n, value: c.rate, low: c.low, high: c.high }));

  return (
    <div className="space-y-4 lg:space-y-5">
      <div>
        <Link href="/backtests" className="inline-flex items-center gap-1.5 text-sm text-ink-3 transition-colors hover:text-ink">
          <NavIcon name="arrow" size={15} className="rotate-180" />
          All backtests
        </Link>
        <h1 className="mt-2 text-[28px] leading-[34px] text-ink sm:text-[32px] sm:leading-[38px]">
          {HORIZON_LABEL[run.horizon]} backtest {run.id} <span className="font-sans text-base font-normal tracking-normal text-ink-3">{HORIZON_SPAN[run.horizon]}</span>
        </h1>
        <p className="mt-2 max-w-[80ch] text-[15px] leading-6 text-ink-2">
          Signals checked {run.every && run.every > 1 ? `every ${run.every} sessions` : "every session"} from {formatDate(s.from)} to {formatDate(s.to)} (
          {int(s.sessions)} sessions) on {universeText(run)}. Code{" "}
          {run.code && /^[0-9a-f]{7,40}$/.test(run.code) ? (
            <a href={`${REPO}/commit/${run.code}`} className="link num" rel="noreferrer" target="_blank">
              {run.code.slice(0, 7)}
            </a>
          ) : (
            (run.code ?? "not recorded")
          )}
          , saved {formatIstTime(run.createdAt, true)}.
        </p>
        {verdict.kind === "POSITIVE" ? (
          <p className="mt-3 max-w-[80ch] text-sm text-ink-2">{verdict.text}</p>
        ) : (
          <p className="mt-3 flex max-w-[80ch] gap-2 rounded-control border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn">
            <CautionIcon className="mt-[3px]" />
            {verdict.text}
          </p>
        )}
      </div>

      <Panel title="Trades" info={<Info k="expectancy" />} lede="Every closed trade, after all costs." source="Closed trades, after brokerage, taxes, charges and slippage. Intervals are 95%: the range the average would fall in on most repeats of the same rules.">
        <TradeFigures s={s} />
      </Panel>

      <div className="grid items-start gap-4 lg:grid-cols-12 lg:gap-5">
        <Panel className="lg:col-span-8" title="Portfolio against Nifty 50" lede="The account's value and Nifty 50, both starting at 100." source="The calls run through one account, marked to market at every close, against holding Nifty 50 (price index, no dividends) on the same sessions. Both start at 100.">
          {curve?.length ? <EquityCharts points={curve} /> : <Empty>No equity curve stored for this run.</Empty>}
        </Panel>
        <div className="space-y-4 lg:col-span-4 lg:space-y-5">
          <Panel title="Measures" info={<Info k="sharpe" />} source="Sharpe and Sortino against a 0% risk-free rate: compare the two columns, not either with zero.">
            <PortfolioTable p={s.portfolio.stats} b={s.benchmark} />
          </Panel>
          <Panel title="Calendar years" source="From each year's last session; the first and last years are part years.">
            {years?.length ? <YearTable ends={years} /> : <Empty>No curve to read.</Empty>}
          </Panel>
        </div>
      </div>

      <Panel title="How the portfolio ran" source="Calls on the same session are taken in order of confidence; size never depends on the score.">
        <PortfolioFacts s={s} />
      </Panel>

      <div className="grid items-start gap-4 lg:grid-cols-12 lg:gap-5">
        <Panel className="lg:col-span-7" title="By quarter" info={<Info k="confidenceInterval" />} aside={`${folds.length} ${folds.length === 1 ? "window" : "windows"} of about 63 sessions`}>
          {folds.length ? (
            <IntervalTable
              rows={folds}
              head="Signals"
              valueHead="Expectancy"
              kind="return"
              showWin
              note="Each window holds the trades whose signal fell in it. A coloured whisker lies wholly above or below zero; a result that holds in one stretch only is not evidence of an edge."
            />
          ) : (
            <Empty>No folds stored.</Empty>
          )}
        </Panel>
        <Panel className="lg:col-span-5" title="Confidence and outcome" info={<Info k="confidence" />}>
          {calibration.length ? (
            <IntervalTable
              rows={calibration}
              head="Confidence"
              valueHead="Target first"
              kind="rate"
              note="How often the first target came before the stop, by the call's confidence (a rate needs 30 resolved trades). Confidence measures how much the evidence agrees; if the rates are level across bands, it does not separate winners from losers and must not be read as a probability."
            />
          ) : (
            <Empty>No calibration stored.</Empty>
          )}
        </Panel>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2 lg:gap-5">
        <Panel title="By market mood at the signal" info={<Info k="regime" />}>
          <IntervalTable
            rows={statRows(s.byRegime, (k) => REGIME_LABEL[k] ?? k, ["BULLISH", "SIDEWAYS", "BEARISH"])}
            head="Regime"
            valueHead="Expectancy"
            kind="return"
            showWin
            note="The rules allow no buys in a bearish market."
          />
        </Panel>
        <Panel title="By company size" info={<Info k="marketCap" />}>
          <IntervalTable
            rows={statRows(s.byCapCategory, (k) => CAP_LABEL[k] ?? k, ["LARGE", "MID", "SMALL", "MICRO", "UNKNOWN"])}
            head="Size"
            valueHead="Expectancy"
            kind="return"
            showWin
            note="Sizes from NSE's index lists today; stocks outside them, including every stock that stopped trading, have none."
          />
        </Panel>
        <Panel title="By entry">
          <IntervalTable rows={statRows(s.byEntryType, (k) => ENTRY[k] ?? k, ["BREAKOUT", "PULLBACK"])} head="Entry" valueHead="Expectancy" kind="return" showWin />
        </Panel>
        <Panel title="By call">
          <IntervalTable
            rows={statRows(s.byRecommendation, (k) => REC_LABEL[k as Recommendation] ?? k, ["STRONG_BUY", "BUY"])}
            head="Call"
            valueHead="Expectancy"
            kind="return"
            showWin
            note="Groups that look better or worse were picked out after the fact: hypotheses for a later period, not rules."
          />
        </Panel>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-12 lg:gap-5">
        <Panel className="lg:col-span-7" title="From signal to trade" lede="How many buy calls became trades, and why the rest did not.">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-4 px-4 pb-5 text-sm sm:grid-cols-4 sm:px-5">
            <div>
              <dt className="text-xs text-ink-3">New buy signals</dt>
              <dd className="figure mt-0.5 text-[18px] font-semibold text-ink">{int(s.newBuys)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Skipped, stock already live</dt>
              <dd className="figure mt-0.5 text-[18px] font-semibold text-ink">{int(s.skippedLive)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Never entered</dt>
              <dd className="figure mt-0.5 text-[18px] font-semibold text-ink">{int(noEntryTotal)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Entered</dt>
              <dd className="figure mt-0.5 text-[18px] font-semibold text-ink">{int(s.entered)}</dd>
            </div>
          </dl>
          <CountTable counts={s.noEntry} labels={NO_ENTRY_LABEL} head="Why an order was never filled" />
        </Panel>
        <div className="space-y-4 lg:col-span-5 lg:space-y-5">
          <Panel title="How trades ended">
            <CountTable counts={s.exitReasons} labels={EXIT_LABEL} head="Last exit" />
          </Panel>
          {dl ? (
            <Panel title="Stocks that stopped trading" source="Sold at the last close: fair for a merger or a delisting offer, too kind for a suspension.">
              <p className="px-4 pb-5 text-sm text-ink-2 sm:px-5">
                {dl.trades ? (
                  <>
                    <span className="num text-ink">{int(dl.trades)}</span> trades were open when their stock stopped trading, on average{" "}
                    <span className="num text-ink">{pct(dl.meanNetReturnPct, 1)}</span>.{" "}
                    {dl.expectancyIfTradeForTradeWorthlessPct != null ? (
                      <>
                        Counting those that had moved to the trade-for-trade segment as worthless gives an expectancy of{" "}
                        <span className="num text-ink">{pct(dl.expectancyIfTradeForTradeWorthlessPct)}</span>.
                      </>
                    ) : (
                      <>None had moved to the trade-for-trade segment, a common sign of trouble.</>
                    )}
                  </>
                ) : (
                  "No trade was open when its stock stopped trading."
                )}
              </p>
            </Panel>
          ) : null}
        </div>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2 lg:gap-5">
        <Panel title="Costs and fill rules" source="Today's rates applied to the whole period; slippage is an assumption, not a measurement.">
          <dl className="px-4 pb-4 text-sm sm:px-5">
            {costRows(s.costs).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 border-t border-line py-2 first:border-t-0">
                <dt className="text-ink-2">{k}</dt>
                <dd className="num text-right text-ink">{v}</dd>
              </div>
            ))}
            {rules.fillWindow != null ? (
              <div className="flex justify-between gap-4 border-t border-line py-2">
                <dt className="text-ink-2">Pullback order</dt>
                <dd className="num text-right text-ink">a limit at the top of the zone, for {rules.fillWindow} sessions</dd>
              </div>
            ) : null}
            {rules.breakoutWindow != null ? (
              <div className="flex justify-between gap-4 border-t border-line py-2">
                <dt className="text-ink-2">Breakout order</dt>
                <dd className="num text-right text-ink">a close in the zone within {rules.breakoutWindow} sessions, bought at the next open</dd>
              </div>
            ) : null}
            {rules.timeStopSessions != null ? (
              <div className="flex justify-between gap-4 border-t border-line py-2">
                <dt className="text-ink-2">Time stop</dt>
                <dd className="num text-right text-ink">
                  {rules.timeStopSessions} sessions without the first target; {rules.maxHoldSessions ?? rules.timeStopSessions * 2} for the rest after it
                </dd>
              </div>
            ) : null}
          </dl>
        </Panel>
        <Panel title="Known biases of this run">
          {s.biases.length ? (
            <ul className="list-disc space-y-1.5 px-4 pb-5 pl-9 text-sm text-ink-2 marker:text-ink-3 sm:px-5 sm:pl-10">
              {s.biases.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          ) : (
            <Empty>None recorded.</Empty>
          )}
        </Panel>
      </div>
    </div>
  );
}
