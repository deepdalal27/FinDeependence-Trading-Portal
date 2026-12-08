import type { Metadata } from "next";
import Link from "next/link";
import { istDate } from "@fd/core";
import { EquityCharts } from "@/components/backtest";
import { AddTradeForm, PlanForm } from "@/components/forms";
import { Empty, Panel } from "@/components/Panel";
import { AllocationBars, BreachList, HoldingsTable, LedgerTable, SummaryTiles, rupees, signedRupees } from "@/components/portfolio";
import { NoDatabase, UserTablesMissing } from "@/components/states";
import { CAP_LABEL, NA, TONE_TEXT, formatDate, pct, price, toneOf } from "@/lib/format";
import { buildPortfolio } from "@/lib/portfolio";
import { getDb } from "@/lib/server/db";
import { readPortfolioData, userTablesReady } from "@/lib/server/userdata";

export const metadata: Metadata = { title: "Portfolio" };
// The user's own data: read on every visit, never cached.
export const dynamic = "force-dynamic";

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default async function PortfolioPage({ searchParams }: PageProps<"/portfolio">) {
  const db = getDb();
  if (!db) return <NoDatabase />;
  if (!(await userTablesReady(db))) return <UserTablesMissing page="portfolio" />;
  const sp = await searchParams;
  const v = buildPortfolio(await readPortfolioData(db));
  const today = istDate(new Date());
  const editing = v.holdings.find((h) => h.symbol === one(sp.edit)?.toUpperCase()) ?? null;
  const asOf = v.session ? `closes of ${formatDate(v.session)}` : "no analysed session yet";

  const addTrade = (
    <Panel title="Add a trade" source="Trades you enter here are yours alone. The portal places no orders.">
      <div className="px-4 pb-4">
        <AddTradeForm today={today} />
      </div>
    </Panel>
  );

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
        <div>
          <h1 className="text-2xl text-ink">Portfolio</h1>
          <p className="text-sm text-ink-3">
            Your holdings from the trades you enter, valued at NSE end-of-day {asOf}. Not live prices.
          </p>
        </div>
        <p className="text-xs text-ink-3">
          Capital {rupees(v.settings.capital)}
          {v.settingsSaved ? "" : " (the default)"}.{" "}
          <Link href="/settings" className="link">
            Change it in Settings
          </Link>
        </p>
      </header>

      {v.empty ? (
        <>
          <Panel title="No trades yet">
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

          {v.issues.length ? (
            <section role="note" className="rounded-md border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">
              <h2 className="text-base text-warn">Check these</h2>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {v.issues.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-4">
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
                  <div className="px-4 pb-4">
                    <PlanForm symbol={editing.symbol} stop={editing.stop} target={editing.target} signalStop={editing.signalStop} />
                  </div>
                </Panel>
              ) : null}

              <Panel
                title="Holdings"
                aside={`${v.holdings.length} stock${v.holdings.length === 1 ? "" : "s"}`}
                source={`Values at ${asOf}, adjusted for splits and bonuses. Average cost includes buy charges. Calls are the portal's swing and positional signals, which are not validated.`}
              >
                {v.holdings.length ? <HoldingsTable holdings={v.holdings} /> : <Empty>You hold nothing now: every stock bought has been sold.</Empty>}
              </Panel>

              <Panel
                title="Value against Nifty 50"
                aside={v.curve.length ? `${formatDate(v.curve[0]!.date)} to ${formatDate(v.curve.at(-1)!.date)}` : undefined}
                source="Value is your capital less purchases plus sales, after charges, plus holdings at each close. Dividends, deposits and withdrawals are not included. Nifty 50 is the price index on the same sessions."
              >
                {v.curve.length ? (
                  <>
                    <p className="px-4 text-sm text-ink-2">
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
                <Panel title="Closed positions" source="Realised profit and loss after charges, by average cost.">
                  <ul className="divide-y divide-line border-t border-line">
                    {v.closed.map((c) => (
                      <li key={c.symbol} className="flex items-baseline justify-between gap-3 px-4 py-2 text-sm">
                        <span className="min-w-0 truncate">
                          <Link href={`/stock/${encodeURIComponent(c.symbol)}`} className="font-cond font-semibold text-ink hover:text-gold">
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

            <div className="min-w-0 space-y-4">
              <Panel
                title="Risk"
                aside={
                  <Link href="/settings" className="link">
                    Limits
                  </Link>
                }
                source="Checked against your limits in Settings at the latest close. Correlations use up to 120 shared sessions of daily returns."
              >
                <BreachList breaches={v.breaches} />
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line px-4 py-3 text-sm">
                  <div>
                    <dt className="text-xs text-ink-3">At risk to the stops</dt>
                    <dd className="num text-ink">{v.risk.openRiskPct == null ? NA : `${v.risk.openRiskPct.toFixed(2)}%`}</dd>
                    <dd className="text-2xs text-ink-3">limit {v.settings.maxOpenRiskPct}%</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">Below the peak value</dt>
                    <dd className="num text-ink">{v.risk.drawdownPct == null ? NA : `${v.risk.drawdownPct.toFixed(1)}%`}</dd>
                    <dd className="text-2xs text-ink-3">limit {v.settings.maxDrawdownPct}%</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">Average correlation</dt>
                    <dd className="num text-ink">{v.risk.averageCorrelation == null ? NA : v.risk.averageCorrelation.toFixed(2)}</dd>
                    <dd className="text-2xs text-ink-3">between holdings</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">Largest holding</dt>
                    <dd className="num text-ink">{v.concentration.topPct == null ? NA : `${v.concentration.topPct.toFixed(1)}%`}</dd>
                    <dd className="text-2xs text-ink-3">
                      of holdings; like {v.concentration.effectiveHoldings == null ? NA : v.concentration.effectiveHoldings.toFixed(1)} equal ones
                    </dd>
                  </div>
                </dl>
              </Panel>

              <Panel title="Allocation" source="Shares of the total value, cash included. Sectors and sizes are NSE's current classification.">
                <div className="space-y-4 px-4 pb-4">
                  {v.sectors.length ? (
                    <div>
                      <h3 className="mb-2 text-xs font-normal text-ink-3">By sector</h3>
                      <AllocationBars rows={v.sectors} label={(k) => k} />
                    </div>
                  ) : null}
                  {v.sizes.length ? (
                    <div>
                      <h3 className="mb-2 text-xs font-normal text-ink-3">By size</h3>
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
            aside={`${v.trades.length}`}
            source="As entered, newest first. Where a split or bonus came later, the line below shows the trade in today's shares."
          >
            <LedgerTable trades={v.trades} />
          </Panel>
        </>
      )}
    </div>
  );
}
