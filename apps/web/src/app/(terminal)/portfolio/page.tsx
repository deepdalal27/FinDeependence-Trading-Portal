import type { Metadata } from "next";
import Link from "next/link";
import { istDate } from "@fd/core";
import { EquityCharts } from "@/components/backtest";
import { AddTradeForm, PlanForm } from "@/components/forms";
import { CautionIcon } from "@/components/icons";
import { LiveHoldingsToday } from "@/components/live";
import { Empty, PageHeader, Panel } from "@/components/Panel";
import { AllocationBars, BreachList, HoldingsTable, LedgerTable, SummaryTiles, rupees, signedRupees } from "@/components/portfolio";
import { NoDatabase, UserTablesMissing } from "@/components/states";
import { Info, Term } from "@/components/Term";
import { CAP_LABEL, NA, TONE_TEXT, formatDate, pct, price, toneOf } from "@/lib/format";
import { buildPortfolio } from "@/lib/portfolio";
import { getDb } from "@/lib/server/db";
import { readPortfolioData, userTablesReady } from "@/lib/server/userdata";

export const metadata: Metadata = { title: "Portfolio" };
// The user's own data: read on every visit, never cached.
export const dynamic = "force-dynamic";

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
/** An NSE symbol from the address (a stock page's "Add a trade" link), or nothing. */
const symbolParam = (v: string | undefined) => {
  const s = v?.trim().toUpperCase();
  return s && /^[A-Z0-9][A-Z0-9&_.-]{0,19}$/.test(s) ? s : "";
};

export default async function PortfolioPage({ searchParams }: PageProps<"/portfolio">) {
  const db = getDb();
  if (!db) return <NoDatabase />;
  if (!(await userTablesReady(db))) return <UserTablesMissing page="portfolio" />;
  const sp = await searchParams;
  const v = buildPortfolio(await readPortfolioData(db));
  const today = istDate(new Date());
  const editing = v.holdings.find((h) => h.symbol === one(sp.edit)?.toUpperCase()) ?? null;
  const asOf = v.session ? `closes of ${formatDate(v.session)}` : "no analysed session yet";

  const startSymbol = symbolParam(one(sp.symbol));
  const addTrade = (
    <Panel
      id="add-trade"
      className="scroll-mt-20"
      title={startSymbol ? `Add a trade in ${startSymbol}` : "Add a trade"}
      lede="A buy or a sell from your contract note. Your holdings, profit and risk update at once."
      source="Trades you enter here are yours alone. The portal places no orders."
    >
      <div className="px-4 pb-5 sm:px-5">
        <AddTradeForm today={today} symbol={startSymbol} />
      </div>
    </Panel>
  );

  return (
    <div className="space-y-4 lg:space-y-5">
      <PageHeader
        title="Portfolio"
        lede={<>Your holdings from the trades you enter, valued at NSE <Term k="endOfDay">end-of-day</Term> {asOf}. During the session a line below shows today&apos;s move at live prices.</>}
        aside={
          <p className="rounded-panel border border-line bg-panel px-4 py-2.5 text-xs text-ink-3">
            Capital <span className="num font-semibold text-ink">{rupees(v.settings.capital)}</span>
            {v.settingsSaved ? "" : " (the default)"}.{" "}
            <Link href="/settings" className="link text-ink-2">
              Change it in Settings
            </Link>
          </p>
        }
      />

      {v.empty ? (
        <>
          <Panel title="No trades yet" lede="Start by adding a trade below.">
            <Empty>
              Add the trades you have made, buys and sells, with the date, quantity and price from your contract notes. The portfolio
              then shows your holdings, profit and loss, allocation and risk against the limits in Settings.
            </Empty>
          </Panel>
          {addTrade}
        </>
      ) : (
        <>
          <SummaryTiles v={v} />

          {v.holdings.length ? (
            <LiveHoldingsToday
              session={v.session}
              holdings={v.holdings.map((h) => ({ symbol: h.symbol, shares: h.shares, close: h.close, stop: h.stop, target: h.target }))}
            />
          ) : null}

          {v.issues.length ? (
            <section role="note" className="rounded-panel border border-warn/35 bg-warn-soft px-4 py-3 text-sm text-warn sm:px-5">
              <h2 className="flex items-center gap-2 text-base text-warn">
                <CautionIcon className="mt-0!" />
                Check these
              </h2>
              <ul className="mt-1.5 list-disc space-y-1 pl-5">
                {v.issues.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </section>
          ) : null}

          {editing ? (
            <Panel
              id="plan"
              title={`Stop and target for ${editing.symbol}`}
              aside={
                <Link href="/portfolio" className="link">
                  Done
                </Link>
              }
              source={`In today's prices (last close ${price(editing.close)}). Later splits and bonuses adjust them for you.`}
            >
              <div className="px-4 pb-5 sm:px-5">
                <PlanForm symbol={editing.symbol} stop={editing.stop} target={editing.target} signalStop={editing.signalStop} />
              </div>
            </Panel>
          ) : null}

          <Panel
            title="Holdings"
            lede="What you own now, what it is worth at the last close, and your own stop and target for each."
            aside={`${v.holdings.length} stock${v.holdings.length === 1 ? "" : "s"}`}
            source={`Values at ${asOf}, adjusted for splits and bonuses. Average cost includes buy charges. Calls are the portal's swing and positional signals, which are not validated.`}
          >
            {v.holdings.length ? <HoldingsTable holdings={v.holdings} /> : <Empty>You hold nothing now: every stock bought has been sold.</Empty>}
          </Panel>

          <div className="grid gap-4 lg:gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-4 lg:space-y-5">
              <Panel
                title="Value against Nifty 50"
                aside={v.curve.length ? `${formatDate(v.curve[0]!.date)} to ${formatDate(v.curve.at(-1)!.date)}` : undefined}
                source="Value is your capital less purchases plus sales, after charges, plus holdings at each close. Dividends, deposits and withdrawals are not included. Nifty 50 is the price index on the same sessions."
              >
                {v.curve.length ? (
                  <>
                    <p className="px-4 text-sm text-ink-2 sm:px-5">
                      Over this period your account{" "}
                      <span className={`num ${TONE_TEXT[toneOf(v.curveReturnPct)]}`}>{pct(v.curveReturnPct, 1)}</span>, Nifty 50{" "}
                      <span className={`num ${TONE_TEXT[toneOf(v.niftyReturnPct)]}`}>{pct(v.niftyReturnPct, 1)}</span>. Most of an account in cash moves
                      little, so compare with the share you had invested.
                    </p>
                    <EquityCharts points={v.curve} />
                  </>
                ) : (
                  <Empty>The chart needs two sessions after your first trade, and a capital in Settings larger than what you have bought.</Empty>
                )}
              </Panel>

              {v.closed.length ? (
                <Panel title="Closed positions" lede="Stocks you have sold completely." source="Realised profit and loss after charges, by average cost.">
                  <ul className="divide-y divide-line border-t border-line">
                    {v.closed.map((c) => (
                      <li key={c.symbol} className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-sm sm:px-5">
                        <span className="min-w-0 truncate">
                          <Link href={`/stock/${encodeURIComponent(c.symbol)}`} className="font-display text-[15px] font-semibold text-ink transition-colors hover:text-gold">
                            {c.symbol}
                          </Link>{" "}
                          <span className="text-xs text-ink-3">{c.name ?? ""}</span>
                        </span>
                        <span className={`num shrink-0 ${TONE_TEXT[toneOf(c.realised)]}`}>{signedRupees(c.realised)}</span>
                      </li>
                    ))}
                  </ul>
                </Panel>
              ) : null}
            </div>

            <div className="min-w-0 space-y-4 lg:space-y-5">
              <Panel
                title="Risk"
                lede="How much you could lose, checked against your own limits."
                aside={
                  <Link href="/settings" className="link">
                    Limits
                  </Link>
                }
                source="Checked against your limits in Settings at the latest close. Correlations use up to 120 shared sessions of daily returns."
              >
                <BreachList breaches={v.breaches} />
                <dl className="grid grid-cols-2 gap-x-4 gap-y-4 border-t border-line px-4 py-4 text-sm sm:px-5">
                  <div>
                    <dt className="text-xs text-ink-3">
                      At risk to the <Term k="stop">stops</Term>
                    </dt>
                    <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{v.risk.openRiskPct == null ? NA : `${v.risk.openRiskPct.toFixed(2)}%`}</dd>
                    <dd className="text-2xs text-ink-3">limit {v.settings.maxOpenRiskPct}%</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">
                      <Term k="drawdown">Below the peak value</Term>
                    </dt>
                    <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{v.risk.drawdownPct == null ? NA : `${v.risk.drawdownPct.toFixed(1)}%`}</dd>
                    <dd className="text-2xs text-ink-3">limit {v.settings.maxDrawdownPct}%</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">Average correlation</dt>
                    <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{v.risk.averageCorrelation == null ? NA : v.risk.averageCorrelation.toFixed(2)}</dd>
                    <dd className="text-2xs text-ink-3">between holdings, 1 moves together</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">Largest holding</dt>
                    <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{v.concentration.topPct == null ? NA : `${v.concentration.topPct.toFixed(1)}%`}</dd>
                    <dd className="text-2xs text-ink-3">
                      of holdings; like {v.concentration.effectiveHoldings == null ? NA : v.concentration.effectiveHoldings.toFixed(1)} equal ones
                    </dd>
                  </div>
                </dl>
              </Panel>

              <Panel title="Allocation" lede="Where your money sits, cash included." source="Shares of the total value, cash included. Sectors and sizes are NSE's current classification.">
                <div className="space-y-5 px-4 pb-5 sm:px-5">
                  {v.sectors.length ? (
                    <div>
                      <h3 className="mb-2.5 text-sm text-ink">By sector</h3>
                      <AllocationBars rows={v.sectors} label={(k) => k} />
                    </div>
                  ) : null}
                  {v.sizes.length ? (
                    <div>
                      <h3 className="mb-2.5 flex items-center gap-2 text-sm text-ink">
                        By company size <Info k="marketCap" />
                      </h3>
                      <AllocationBars rows={v.sizes} label={(k) => CAP_LABEL[k] ?? k} />
                    </div>
                  ) : null}
                  <p className="num text-sm text-ink-2">Cash {v.cashWeightPct == null ? NA : `${v.cashWeightPct.toFixed(1)}%`}</p>
                </div>
              </Panel>
            </div>
          </div>

          {addTrade}

          <Panel
            title="Trades"
            lede="Every trade you have entered. Delete one entered by mistake."
            aside={`${v.trades.length} trade${v.trades.length === 1 ? "" : "s"}`}
            source="As entered, newest first. Where a split or bonus came later, the line below shows the trade in today's shares."
          >
            <LedgerTable trades={v.trades} />
          </Panel>
        </>
      )}
    </div>
  );
}
