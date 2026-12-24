import type { Metadata } from "next";
import Link from "next/link";
import type { Horizon } from "@fd/quant";
import { BreadthBlock, ForwardRecord, IndexBoard, MarketMood, RiskList, SectorList } from "@/components/market";
import { MacroTable, NewsList, NewsSource } from "@/components/news";
import { Empty, Panel } from "@/components/Panel";
import { ChangeItem, IdeaItem, UnusualItem } from "@/components/signals";
import { StartHere } from "@/components/StartHere";
import { CautionIcon } from "@/components/icons";
import { LiveBoardAside, LiveFeed } from "@/components/live";
import { NoDatabase, NoSession } from "@/components/states";
import { Info, Term } from "@/components/Term";
import { HORIZON_LABEL, HORIZON_SPAN, formatDate, formatIstTime, int } from "@/lib/format";
import { buildRisks } from "@/lib/risks";
import {
  loadBacktestVerdicts,
  loadBreadth,
  loadCallCounts,
  loadExchangeBreadth,
  loadFilterCounts,
  loadIdeas,
  loadIndexSeries,
  loadMacro,
  loadMacroNews,
  loadNewsFor,
  loadNewsStatus,
  loadOutcomeSummary,
  loadRegime,
  loadRegimeHistory,
  loadSectors,
  loadSignalChanges,
  loadStatus,
  loadUnusualVolume,
} from "@/lib/server/data";
import { BUY_CALLS } from "@/lib/server/queries";
import { verdictFor } from "@/lib/verdict";

export const metadata: Metadata = { title: "Today" };
export const revalidate = 3600;

const BOARD = ["Nifty 50", "Nifty Bank", "Nifty Next 50", "Nifty Midcap 150", "Nifty Smallcap 250", "India VIX"];
const TOP = 3;
const HORIZON_TERM = { SWING: "swing", POSITIONAL: "positional" } as const;

export default async function Today() {
  const status = await loadStatus();
  if (!status) return <NoDatabase />;
  if (!status.session) return <NoSession />;
  const [regime, history, breadth, exchange, indices, sectors, swing, positional, changes, unusual, filters, outcomes, verdicts, counts, macro, macroNews, newsThrough] =
    await Promise.all([
      loadRegime(),
      loadRegimeHistory(366),
      loadBreadth(130),
      loadExchangeBreadth(),
      loadIndexSeries(BOARD, 66),
      loadSectors(),
      loadIdeas({ horizons: ["SWING"], recommendations: BUY_CALLS, limit: TOP }),
      loadIdeas({ horizons: ["POSITIONAL"], recommendations: BUY_CALLS, limit: TOP }),
      loadSignalChanges(8),
      loadUnusualVolume({ minRvol: 2, limit: 8 }),
      loadFilterCounts(),
      loadOutcomeSummary(),
      loadBacktestVerdicts(),
      loadCallCounts(),
      loadMacro(),
      loadMacroNews(7),
      loadNewsStatus(),
    ]);
  const ideaNews = await loadNewsFor([...new Set([...(swing ?? []), ...(positional ?? [])].map((i) => i.symbol))], 4);
  const now = new Date();
  const session = status.session;
  const risks = buildRisks({ session, now, regime, breadth: breadth?.at(-1), filters: filters ?? [], verdicts: verdicts ?? [] });
  const sectorRows = (sectors ?? []).filter((s) => s.scheme === "SECTOR_INDEX");
  const leaders = sectorRows.slice(0, 5);
  const laggards = sectorRows.length > 8 ? sectorRows.slice(-3) : [];
  const buys = (h: Horizon) => (counts ?? []).filter((c) => c.horizon === h && BUY_CALLS.includes(c.recommendation)).reduce((a, c) => a + c.n, 0);
  const stocks = breadth?.at(-1)?.traded;

  return (
    <div className="space-y-4 lg:space-y-5">
      <StartHere />
      <LiveFeed indices={BOARD} symbols={[...(swing ?? []), ...(positional ?? [])].map((i) => i.symbol)} />
      <div className="grid gap-4 lg:grid-cols-12 lg:gap-5">
        <div className="lg:col-span-8">
          {regime ? (
            <MarketMood regime={regime} history={history ?? []} />
          ) : (
            <Panel title="Market mood">
              <Empty>The market mood has not been worked out yet: it needs the first analytics run.</Empty>
            </Panel>
          )}
        </div>

        <Panel
          className="lg:col-span-4"
          title="Indices"
          aside={<LiveBoardAside session={session} closeLabel={`Close ${formatDate(session, { year: false })}`} />}
          source="NSE index closes, end of day. During the session the level and the day's change are NSE's live values, delayed 1–3 minutes; the 3-month change stays on closes. SENSEX is not shown: no BSE data source is connected."
        >
          {indices?.length ? <IndexBoard series={indices} session={session} /> : <Empty>No index closes stored yet.</Empty>}
        </Panel>

        <Panel
          className="lg:col-span-8"
          title="Today's best ideas"
          info={<Info k="call" />}
          lede="The buy calls the evidence agrees on most, each with a plan: where to buy, where the idea is wrong (stop), and where to take profit."
          aside={
            <Link href="/ideas" className="link whitespace-nowrap">
              All {int(buys("SWING") + buys("POSITIONAL"))} buys
            </Link>
          }
          source={`From the end-of-day analysis of ${formatDate(session)}, ordered by confidence. Confidence is how much of the evidence agrees, not a probability of profit. During the session each plan also shows NSE's live price, delayed 1–3 minutes. Long only, paper trading.`}
        >
          <div className="grid md:grid-cols-2 md:divide-x md:divide-line">
            {(
              [
                ["SWING", swing],
                ["POSITIONAL", positional],
              ] as const
            ).map(([h, list]) => {
              const v = verdictFor(verdicts?.find((r) => r.horizon === h));
              return (
                <div key={h} className="min-w-0 border-t border-line first:border-t-0 md:border-t-0">
                  <div className="px-4 pt-2 pb-2 sm:px-5">
                    <h3 className="text-[15px] text-ink">
                      <Term k={HORIZON_TERM[h]}>{HORIZON_LABEL[h]}</Term> <span className="font-sans text-xs font-normal text-ink-3">{HORIZON_SPAN[h]}</span>
                    </h3>
                    <p className={`mt-1 flex gap-1.5 text-2xs ${v.kind === "POSITIVE" ? "text-ink-3" : "text-warn"}`}>
                      {v.kind === "POSITIVE" ? null : <CautionIcon />}
                      <span>{v.text}</span>
                    </p>
                  </div>
                  {list?.length ? (
                    <ul>
                      {list.map((i) => (
                        <IdeaItem key={i.symbol} idea={i} />
                      ))}
                    </ul>
                  ) : (
                    <Empty>No buy calls for this holding period today.</Empty>
                  )}
                </div>
              );
            })}
          </div>
        </Panel>

        <Panel
          className="lg:col-span-4"
          title="Risks"
          lede="Read these before acting on any idea, most serious first."
          source="From the market mood, participation, the hard filters and the latest backtest of each holding period."
        >
          <RiskList items={risks} />
        </Panel>

        <Panel
          className="lg:col-span-4"
          title="Economy"
          lede="The rupee, oil, interest rates and inflation: what the whole market has to live with."
          source="European Central Bank, US Treasury, US Energy Information Administration and Bank for International Settlements. The rupee rate is worked out from the ECB's euro rates. Daily or monthly readings, not live, and not part of the scores."
        >
          {macro?.length ? <MacroTable rows={macro} /> : <Empty>No readings loaded yet: the next daily update brings them.</Empty>}
        </Panel>

        <Panel className="lg:col-span-8" title="News" lede="The economy and the market, then the companies in today's best ideas." source={<NewsSource through={newsThrough} />}>
          {macroNews?.length ? <NewsList items={macroNews} /> : <Empty>{newsThrough ? "No headline about the economy in the last week." : "No headlines loaded yet: the next daily update brings them."}</Empty>}
          {ideaNews?.length ? (
            <div className="border-t border-line">
              <h3 className="px-4 pt-3 pb-1 text-[15px] text-ink sm:px-5">Today&apos;s ideas in the news</h3>
              <NewsList items={ideaNews} showSymbol />
            </div>
          ) : null}
        </Panel>

        <Panel
          className="lg:col-span-4"
          title="Sectors"
          info={<Info k="sectorRotation" />}
          aside={
            <Link href="/markets" className="link">
              All sectors
            </Link>
          }
          source="NSE sector indices ranked against Nifty 50; the bar is the 3-month return relative to Nifty 50."
        >
          {leaders.length ? (
            <>
              <p className="px-4 pb-1 text-2xs text-ink-3 sm:px-5">Strongest</p>
              <SectorList rows={leaders} />
              {laggards.length ? (
                <>
                  <p className="border-t border-line px-4 pt-3 pb-1 text-2xs text-ink-3 sm:px-5">Weakest</p>
                  <SectorList rows={laggards} />
                </>
              ) : null}
            </>
          ) : (
            <Empty>No sector ranking computed yet.</Empty>
          )}
        </Panel>

        <Panel
          className="lg:col-span-4"
          title="Calls that changed"
          info={<Info k="score" />}
          aside={changes?.date ? `${int(changes.total)} on ${formatDate(changes.date, { year: false })}` : undefined}
          source="Every change of call is kept in the signal log with its reasons; a stock's first call is not counted as a change."
        >
          {changes?.changes.length ? (
            <ul>
              {changes.changes.map((c) => (
                <ChangeItem key={c.id} c={c} />
              ))}
            </ul>
          ) : (
            <Empty>No call changed on the latest session.</Empty>
          )}
        </Panel>

        <Panel
          className="lg:col-span-4"
          title="Unusual volume"
          info={<Info k="relativeVolume" />}
          lede="Stocks that traded at least twice their usual volume: often a sign that big buyers or sellers are active."
          source="Volume on the latest session against the stock's recent average; thinly traded stocks left out. The change is close to close, adjusted for splits and bonuses."
        >
          {unusual?.length ? (
            <ul>
              {unusual.map((u) => (
                <UnusualItem key={u.symbol} u={u} />
              ))}
            </ul>
          ) : (
            <Empty>No stock traded twice its usual volume on the latest session.</Empty>
          )}
        </Panel>

        <Panel
          className="lg:col-span-7"
          title="Participation"
          info={<Info k="participation" />}
          lede="How many stocks are above their own averages. When the lines fall while Nifty 50 rises, fewer stocks are carrying the market."
          aside={stocks ? `${int(stocks)} stocks` : undefined}
          source={`Computed from the stored closes, adjusted for splits and bonuses. Advances and declines from NSE when published for the session. Analysed ${formatIstTime(status.analyticsAt, true)}.`}
        >
          {breadth?.length ? <BreadthBlock points={breadth} exchange={exchange ?? null} /> : <Empty>No participation figures computed yet.</Empty>}
        </Panel>

        <Panel
          className="lg:col-span-5"
          title="Paper record"
          info={<Info k="paperRecord" />}
          lede="Every new buy call is followed as if it had been taken, to see how the calls really do. No money is involved."
          source="Played with the backtest's fill rules and costs (open: waiting for an entry or in a trade). Swing results take weeks to arrive, positional up to 12 weeks; the average is shown from 30 closed trades."
        >
          <ForwardRecord groups={outcomes ?? []} />
        </Panel>
      </div>
    </div>
  );
}
