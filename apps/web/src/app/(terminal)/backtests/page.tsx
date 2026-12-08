import type { Metadata } from "next";
import Link from "next/link";
import { EquityCharts } from "@/components/backtest";
import { Empty, Panel } from "@/components/Panel";
import { NoDatabase } from "@/components/states";
import { HORIZON_LABEL, HORIZON_SPAN, TONE_TEXT, formatDate, formatIstTime, int, pct, toneOf } from "@/lib/format";
import { loadBacktestCurve, loadBacktestRuns, loadBacktestVerdicts, loadStatus } from "@/lib/server/data";
import type { BacktestVerdictRow } from "@/lib/server/queries";
import { verdictFor } from "@/lib/verdict";

export const metadata: Metadata = { title: "Backtests" };
export const revalidate = 3600;

const UNIVERSE: Record<string, string> = {
  archive: "Every stock that traded each session",
  stored: "Today's listed stocks (survivorship bias)",
};

const REPO = "https://github.com/deepdalal27/FinDeependence-Trading-Portal";

function HorizonCard({ run, curve }: { run: BacktestVerdictRow; curve: Awaited<ReturnType<typeof loadBacktestCurve>> }) {
  const v = verdictFor(run);
  return (
    <Panel
      title={
        <>
          {HORIZON_LABEL[run.horizon]} <span className="font-sans text-sm font-normal text-ink-3">{HORIZON_SPAN[run.horizon]}</span>
        </>
      }
      aside={`${formatDate(run.fromDate)} to ${formatDate(run.toDate)}`}
      source={`${UNIVERSE[run.universe ?? ""] ?? "Universe not recorded"}. The portfolio and Nifty 50 (price index, same sessions) are indexed to 100 at the start.`}
    >
      <p className={`px-4 text-sm ${v.kind === "POSITIVE" ? "text-ink-2" : "text-warn"}`}>{v.text}</p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 py-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-ink-3">Closed trades</dt>
          <dd className="num text-ink">{int(run.trades)}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">Win rate</dt>
          <dd className="num text-ink">{run.winRate == null ? "—" : `${(run.winRate * 100).toFixed(1)}%`}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">Portfolio a year</dt>
          <dd className={`num ${TONE_TEXT[toneOf(run.cagrPct)]}`}>{pct(run.cagrPct, 1)}</dd>
          <dd className="num text-2xs text-ink-3">Nifty 50 {pct(run.benchmarkCagrPct, 1)}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">Largest drawdown</dt>
          <dd className="num text-ink">{run.maxDrawdownPct == null ? "—" : pct(-run.maxDrawdownPct, 1)}</dd>
        </div>
      </dl>
      {curve?.length ? <EquityCharts points={curve} compact /> : <Empty>No equity curve stored for this run.</Empty>}
      <div className="border-t border-line px-4 py-2.5">
        <Link href={`/backtests/${run.id}`} className="link text-sm">
          All results of this run
        </Link>
      </div>
    </Panel>
  );
}

export default async function BacktestsPage() {
  const status = await loadStatus();
  if (!status) return <NoDatabase />;
  const [verdicts, runs] = await Promise.all([loadBacktestVerdicts(), loadBacktestRuns(50)]);
  const latest = (["SWING", "POSITIONAL"] as const).map((h) => verdicts?.find((v) => v.horizon === h)).filter((v): v is BacktestVerdictRow => !!v);
  const curves = await Promise.all(latest.map((r) => loadBacktestCurve(r.id, 260)));

  return (
    <div className="space-y-3 lg:space-y-4">
      <div>
        <h1 className="text-2xl text-ink">Backtests</h1>
        <p className="mt-1 max-w-[80ch] text-sm text-ink-2">
          Each run replays the signal rules over past sessions with no look-ahead, after NSE charges and slippage. Point-in-time runs use
          every stock that traded each session, so stocks later delisted are included. Runs are made on GitHub, not from this page. The
          rules have not been changed since they were written, and no result here has been used to tune them.
        </p>
      </div>

      {latest.length ? (
        <div className="grid items-start gap-3 lg:grid-cols-2 lg:gap-4">
          {latest.map((r, i) => (
            <HorizonCard key={r.id} run={r} curve={curves[i] ?? null} />
          ))}
        </div>
      ) : (
        <Panel title="No runs yet">
          <Empty>No backtest has been stored. Runs are made by the backtest workflow on GitHub and saved to the database.</Empty>
        </Panel>
      )}

      <div className="grid items-start gap-3 lg:grid-cols-12 lg:gap-4">
        <Panel
          className="lg:col-span-8"
          title="Every run"
          source="All runs are kept, whatever they showed, so the best of many tries cannot pass for the only one. Times in IST."
        >
          {runs?.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-ink-3">
                    <th scope="col" className="px-4 py-1.5 text-left font-normal">Run</th>
                    <th scope="col" className="px-2 py-1.5 text-left font-normal">Period</th>
                    <th scope="col" className="hidden px-2 py-1.5 text-left font-normal md:table-cell">Stocks</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-normal">Trades</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-normal">Expectancy</th>
                    <th scope="col" className="hidden px-2 py-1.5 text-right font-normal sm:table-cell">A year</th>
                    <th scope="col" className="hidden px-4 py-1.5 text-right font-normal sm:table-cell">Code, saved</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id} className="border-t border-line align-top">
                      <td className="px-4 py-1.5">
                        <Link href={`/backtests/${r.id}`} className="link">
                          {HORIZON_LABEL[r.horizon]} {r.id}
                        </Link>
                      </td>
                      <td className="num px-2 py-1.5 text-ink-2">
                        {formatDate(r.fromDate, { year: true })}
                        <span className="block text-2xs text-ink-3">to {formatDate(r.toDate)}</span>
                      </td>
                      <td className="hidden px-2 py-1.5 text-xs text-ink-3 md:table-cell">{UNIVERSE[r.universe ?? ""] ?? "—"}</td>
                      <td className="num px-2 py-1.5 text-right text-ink-2">{int(r.trades)}</td>
                      <td className="num px-2 py-1.5 text-right whitespace-nowrap">
                        <span className={TONE_TEXT[toneOf(r.expectancyPct)]}>{pct(r.expectancyPct)}</span>
                        <span className="block text-2xs text-ink-3">
                          {pct(r.expectancyLowPct)} to {pct(r.expectancyHighPct)}
                        </span>
                      </td>
                      <td className="num hidden px-2 py-1.5 text-right sm:table-cell">
                        <span className={TONE_TEXT[toneOf(r.cagrPct)]}>{pct(r.cagrPct, 1)}</span>
                        <span className="block text-2xs text-ink-3">Nifty {pct(r.benchmarkCagrPct, 1)}</span>
                      </td>
                      <td className="hidden px-4 py-1.5 text-right text-xs sm:table-cell">
                        {r.code && /^[0-9a-f]{7,40}$/.test(r.code) ? (
                          <a href={`${REPO}/commit/${r.code}`} className="link num" rel="noreferrer" target="_blank">
                            {r.code.slice(0, 7)}
                          </a>
                        ) : (
                          <span className="text-ink-3">{r.code ?? "—"}</span>
                        )}
                        <span className="block text-2xs text-ink-3">{formatIstTime(r.createdAt, true)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>No runs stored yet.</Empty>
          )}
        </Panel>
        <Panel className="lg:col-span-4" title="How to read a run">
          <ul className="space-y-2 px-4 pb-3 text-sm text-ink-2">
            <li>
              <span className="text-ink">Expectancy</span> is the average return of a trade after every cost, with a 95% interval. An interval
              that includes zero means the run cannot tell the rules from chance.
            </li>
            <li>
              <span className="text-ink">Weighted by quarter</span> counts each quarter once. When it differs a lot from the average trade, a
              few busy periods are carrying the result.
            </li>
            <li>
              <span className="text-ink">The portfolio</span> takes the calls in order of confidence, with a fixed risk a trade and a cap on
              open positions, so it shows what the calls would have done to an account, against simply holding Nifty 50.
            </li>
            <li>
              <span className="text-ink">Investment calls</span> ({HORIZON_SPAN.INVESTMENT}) are not backtested: they need fundamentals, which
              the automated data does not have yet.
            </li>
          </ul>
          <div className="border-t border-line px-4 py-2.5">
            <Link href="/methodology#backtests" className="link text-sm">
              Method and known biases
            </Link>
          </div>
        </Panel>
      </div>
    </div>
  );
}
