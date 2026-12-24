import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { COMPONENT_LABELS, DEFAULT_REGIME_THRESHOLDS, DEFAULT_SCORING_CONFIG, DEFAULT_SIGNAL_CONFIG, type ComponentKey, type Horizon } from "@fd/quant";
import { PageHeader, Panel } from "@/components/Panel";
import { HORIZON_LABEL, HORIZON_SPAN } from "@/lib/format";
import { loadBacktestVerdicts } from "@/lib/server/data";
import { verdictFor } from "@/lib/verdict";

export const metadata: Metadata = { title: "How it works" };
export const revalidate = 3600;

const REPO = "https://github.com/deepdalal27/FinDeependence-Trading-Portal";
const HORIZONS: Horizon[] = ["SWING", "POSITIONAL", "INVESTMENT"];
const COMPONENTS = Object.keys(COMPONENT_LABELS) as ComponentKey[];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Panel id={id} title={title} className="scroll-mt-20">
      <div className="max-w-[78ch] space-y-3 px-4 pb-5 text-[15px] leading-7 text-ink-2 sm:px-5 [&_.text-ink]:font-medium">{children}</div>
    </Panel>
  );
}

const Doc = ({ file, children }: { file: string; children: ReactNode }) => (
  <a href={`${REPO}/blob/main/docs/${file}`} className="link" rel="noreferrer" target="_blank">
    {children}
  </a>
);

export default async function MethodologyPage() {
  const verdicts = await loadBacktestVerdicts();
  const s = DEFAULT_SCORING_CONFIG;
  const g = DEFAULT_SIGNAL_CONFIG;
  const r = DEFAULT_REGIME_THRESHOLDS;
  return (
    <div className="max-w-[920px] space-y-4 lg:space-y-5">
      <div>
        <PageHeader
          className="mb-0!"
          title="How it works"
          lede={
            <>
              The method behind every number: where the data comes from, how scores and calls are made, how they are tested, and what this
              portal is not. Weights and thresholds below are read from the engine&apos;s own settings, so they are the ones in use. New to
              investing words? Start with the{" "}
              <Link href="/guide" className="link">
                beginner&apos;s guide
              </Link>
              .
            </>
          }
        />
        <nav aria-label="On this page" className="mt-4 flex flex-wrap gap-2 text-sm">
          {[
            ["data", "Data"],
            ["scores", "Scores"],
            ["calls", "Calls"],
            ["plans", "Trade plans"],
            ["backtests", "Backtests"],
            ["limits", "Limits"],
          ].map(([id, label]) => (
            <a key={id} href={`#${id}`} className="rounded-full border border-line-strong px-3 py-1 text-ink-2 transition-colors hover:border-gold hover:text-ink">
              {label}
            </a>
          ))}
        </nav>
      </div>

      <Section id="data" title="Data and its delays">
        <p>
          <span className="text-ink">End-of-day prices</span> are NSE&apos;s official daily closes (the bhavcopy), read from NSE&apos;s public
          data service after the close on weekdays: the load starts at 20:47 IST, with retries at 23:13 and 07:41 IST. Every page shows the
          session it uses and when the analysis ran. Nothing on this portal is real time.
        </p>
        <p>
          <span className="text-ink">Live prices</span> come from NSE&apos;s official live feed, delayed 1–3 minutes and refreshed once a
          minute. During the session the stock pages, the index board, ideas, the portfolio and watchlists show them next to the closes,
          with their time. Calls, scores and charts are computed from closing prices only. The live price is used for one more thing:
          about every 15 minutes in market hours a scheduled check compares it with your stops, targets, watchlist levels and the entry
          zones of watched stocks, and alerts you when one is reached (GitHub can start a check a few minutes late).
        </p>
        <p>
          <span className="text-ink">Prices are stored as traded</span> and adjusted for splits and bonuses when read, so charts and
          indicators do not jump at a split. Dividends are not adjusted (returns are price returns), and demergers have no adjustment
          factor in NSE&apos;s data, so a demerger shows as a fall.
        </p>
        <p>
          <span className="text-ink">Indices</span> are NSE&apos;s, from the same service; years before its two-year window were loaded once
          from NSE&apos;s daily index files. SENSEX and other BSE indices are not shown: no BSE source is connected.{" "}
          <span className="text-ink">Sectors and sizes</span> come from NSE&apos;s index lists and equity list as stored in December 2026, not
          from hand-made lists. They are not refreshed automatically, because NSE&apos;s website terms forbid automated data collection, so a
          stock listed since then has no sector yet.
        </p>
        <p>
          <span className="text-ink">Missing data stays missing.</span> A value that is not available is shown as a dash and never counted as
          zero; a stock with no close on the latest session gets no call. <span className="text-ink">Fundamentals</span> (results, balance
          sheets, cash flow, shareholding, pledges) do not feed the calls yet: NSE&apos;s website terms forbid collecting company filings
          automatically, so they come from StockScans through the owner&apos;s login. For now a stock page reads them when asked and saves
          nothing. Until the calls use them, no stock gets an investment call, and positional scores rest on technical evidence. Details:{" "}
          <Doc file="FUNDAMENTALS.md">fundamentals</Doc>, <Doc file="DATA_PIPELINE.md">data pipeline</Doc>.
        </p>
      </Section>

      <Section id="scores" title="Scores">
        <p>
          Each stock gets eight component scores from 0 to 100. Each is the share of its stated rules that the stock meets (above its
          averages, rising momentum, volume behind up days, and so on), and a component needs {Math.round(s.minRuleShare * 100)}% of its rules
          computable. The composite is their weighted average for each horizon, and needs {Math.round(s.minCoverage * 100)}% of the
          horizon&apos;s weight to be available. These weights are starting hypotheses, not proven ones.
        </p>
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="w-full min-w-[420px] text-sm leading-5">
            <thead>
              <tr className="border-b border-line text-xs text-ink-3">
                <th scope="col" className="px-4 py-2 sm:px-5 text-left font-normal">Component</th>
                {HORIZONS.map((h) => (
                  <th key={h} scope="col" className="px-2.5 py-2 text-right font-normal last:pr-4 sm:last:pr-5">
                    {HORIZON_LABEL[h]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {COMPONENTS.map((k) => (
                <tr key={k} className="border-t border-line first:border-t-0">
                  <th scope="row" className="px-4 py-2 sm:px-5 text-left font-normal text-ink-2">{COMPONENT_LABELS[k]}</th>
                  {HORIZONS.map((h) => (
                    <td key={h} className="num px-2.5 py-2 text-right text-ink last:pr-4 sm:last:pr-5">
                      {s.profiles[h].weights[k] ? `${s.profiles[h].weights[k]}%` : "—"}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t border-line first:border-t-0">
                <th scope="row" className="px-4 py-2 sm:px-5 text-left font-normal text-ink-3">History needed</th>
                {HORIZONS.map((h) => (
                  <td key={h} className="num px-2.5 py-2 text-right text-ink-3 last:pr-4 sm:last:pr-5">
                    {s.profiles[h].minSessions} sessions
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          A separate <span className="text-ink">risk score</span> (volatility, average true range, largest fall in a year, gaps, beta,
          traded value) sets no part of the composite: it can only hold a call back and size a position.{" "}
          <span className="text-ink">Hard filters</span> rule a stock out whatever its score: a median daily traded value under ₹
          {s.minMedianTradedValueCr} crore, 20-day volatility over {s.maxHv20Pct}% a year or a daily range over {s.maxAtrPct}% of the price,
          the trade-for-trade segment, no close on the latest session, critical financial red flags where the company&apos;s results have been read, and seriously adverse news.
          The news check reads headlines, not filings: when at least two news sites report the same serious event about a company in ten days
          (fraud, insolvency, a default, auditor trouble, a SEBI bar, a raid or arrest, a suspension), its calls are blocked; one site alone only
          stops a strong buy. It is matched by name, can miss events and can be wrong, and it could not be tested on past prices, because old
          headlines are not stored. Company filings to the exchanges and NSE&apos;s surveillance lists (ASM, GSM) are not checked. Details: <Doc file="SCORING.md">scoring</Doc>.
        </p>
      </Section>

      <Section id="calls" title="Calls">
        <p>
          Calls are long only, for each horizon separately: <span className="text-ink">strong buy</span> and <span className="text-ink">buy</span>{" "}
          plan an entry; <span className="text-ink">hold</span>, <span className="text-ink">reduce</span> and{" "}
          <span className="text-ink">sell</span> speak to someone who already holds the stock; <span className="text-ink">avoid</span> means a
          hard filter rules it out; <span className="text-ink">insufficient data</span> means the evidence is missing. The composite sets the
          starting call: strong buy from {g.horizons.SWING.strongBuy}, buy from {g.horizons.SWING.buy}, hold from {g.horizons.SWING.hold},
          reduce from {g.horizons.SWING.reduce}, sell below.
        </p>
        <p>The market comes first. A call is then lowered, never raised, when:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>the market regime is bearish (no buys at all), sideways or not known (no strong buys);</li>
          <li>the stock&apos;s sector is lagging Nifty 50 (no strong buys);</li>
          <li>its trend component is too weak for the call, or its risk level is high or extreme (no strong buys);</li>
          <li>the first target is less than {g.horizons.SWING.minRewardRisk} times the risk away (no buy);</li>
          <li>its confidence is under {g.strongBuyConfidence} (no strong buy).</li>
        </ul>
        <p>
          <span className="text-ink">The market regime</span> combines Nifty 50&apos;s trend (six rules: its averages, their slope, ADX
          direction and the 3-month return) with breadth across every stock (shares above their 50- and 200-session averages, advances,
          new highs). It is bullish when the trend score is at least {r.bullishTrend} and breadth at least {r.breadthNeutral}, bearish when
          the trend is at most {r.bearishTrend} and breadth at most {r.breadthNeutral}, and sideways otherwise. India VIX against its own
          past year gives the volatility state.
        </p>
        <p>
          <span className="text-ink">Confidence</span> measures how complete the evidence is and how much the components agree with the
          call. It is not a probability of profit: in the backtests it did not separate winners from losers, and no probability will be
          shown until one is calibrated on enough outcomes.
        </p>
      </Section>

      <Section id="plans" title="Trade plans">
        <p>
          A buy comes with an entry, a stop and two targets, all from the stock&apos;s own prices. A{" "}
          <span className="text-ink">pullback</span> entry is a zone around the last close; a <span className="text-ink">breakout</span>{" "}
          entry waits for a daily close above a resistance or the 52-week high just overhead. The stop sits under a support when one fits,
          within a set number of average true ranges (ATR) of the entry; without a resistance in the way, the targets are multiples of the
          risk.
        </p>
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="w-full min-w-[420px] text-sm leading-5">
            <thead>
              <tr className="border-b border-line text-xs text-ink-3">
                <th scope="col" className="px-4 py-2 sm:px-5 text-left font-normal">Horizon</th>
                <th scope="col" className="px-2.5 py-2 text-right font-normal">Stop</th>
                <th scope="col" className="px-2.5 py-2 text-right font-normal">Targets</th>
                <th scope="col" className="px-4 py-2 sm:px-5 text-right font-normal">Time stop</th>
              </tr>
            </thead>
            <tbody>
              {(["SWING", "POSITIONAL"] as const).map((h) => {
                const c = g.horizons[h];
                return (
                  <tr key={h} className="border-t border-line first:border-t-0">
                    <th scope="row" className="px-4 py-2 sm:px-5 text-left font-normal text-ink-2">
                      {HORIZON_LABEL[h]} <span className="text-xs text-ink-3">{HORIZON_SPAN[h]}</span>
                    </th>
                    <td className="num px-2.5 py-2 text-right text-ink">
                      {c.minStopAtr}–{c.maxStopAtr} ATR
                    </td>
                    <td className="num px-2.5 py-2 text-right text-ink">
                      {c.target1R}R and {c.target2R}R
                    </td>
                    <td className="num px-4 py-2 sm:px-5 text-right text-ink">{c.timeStopSessions} sessions</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p>
          R is the distance from the entry to the stop. The backtests sell half at the first target and move the stop to the entry for the
          rest. A large gap down can open below any stop, so each plan states the stock&apos;s largest gap in a year. Position sizes in the
          backtests risk a fixed share of the account on each trade and never grow with the score. Details:{" "}
          <Doc file="SIGNALS.md">signals</Doc>.
        </p>
      </Section>

      <Section id="backtests" title="Backtests and the paper record">
        <p>
          The <Link href="/backtests" className="link">backtests</Link> replay the rules over about five years of sessions using only what was
          known each day, on every stock that traded each session (stocks later delisted included), with NSE charges, an assumed 0.1%
          slippage on market fills, and conservative fills on daily bars. Results are reported with 95% intervals, by quarter, by market
          regime and against Nifty 50, and every run is kept.
        </p>
        <ul className="space-y-1">
          {(["SWING", "POSITIONAL"] as const).map((h) => {
            const v = verdictFor(verdicts?.find((x) => x.horizon === h));
            return (
              <li key={h}>
                <span className="text-ink">{HORIZON_LABEL[h]}:</span> <span className={v.kind === "POSITIVE" ? "" : "text-warn"}>{v.text}</span>
              </li>
            );
          })}
        </ul>
        <p>
          The rules have not been tuned on these results; any change will be chosen on an earlier period and judged on a later one, with
          every variant recorded.
        </p>
        <p>
          The <span className="text-ink">paper record</span> plays every new buy the daily job makes forward from 7 December 2026 with the
          same rules and costs. It is the only test free of hindsight, and it needs months. Known biases and the full method:{" "}
          <Doc file="BACKTEST.md">backtesting</Doc>.
        </p>
      </Section>

      <Section id="limits" title="Limits and disclaimers">
        <ul className="list-disc space-y-1 pl-5">
          <li>This is a research and paper-trading tool. It places no orders, and nothing here is investment advice.</li>
          <li>It is not registered with SEBI as an investment adviser or research analyst, and its calls are not personal recommendations.</li>
          <li>Calls are produced by stated rules from end-of-day data. They can be wrong, and past results do not predict future ones.</li>
          <li>
            NSE data is used for information and research, under NSE&apos;s terms. It is delayed and may contain errors; check prices with
            your broker before acting.
          </li>
          <li>Investing in shares can lose money, including the whole of a position.</li>
        </ul>
      </Section>
    </div>
  );
}
