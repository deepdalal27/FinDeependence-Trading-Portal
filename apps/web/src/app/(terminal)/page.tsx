import Link from "next/link";
import type { Horizon } from "@fd/quant";
import { BreadthBlock, ForwardRecord, IndexBoard, RegimeHero, RiskList, SectorList } from "@/components/market";
import { Empty, Panel } from "@/components/Panel";
import { ChangeItem, IdeaItem, UnusualItem } from "@/components/signals";
import { NoDatabase, NoSession } from "@/components/states";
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

export const revalidate = 3600;

const BOARD = ["Nifty 50", "Nifty Bank", "Nifty Next 50", "Nifty Midcap 150", "Nifty Smallcap 250", "India VIX"];
const TOP = 3;

export default async function CommandCenter() {
  const status = await loadStatus();
  if (!status) return <NoDatabase />;
  if (!status.session) return <NoSession />;
  const [regime, history, breadth, exchange, indices, sectors, swing, positional, changes, unusual, filters, outcomes, verdicts, counts] =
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
    ]);
  const now = new Date();
  const session = status.session;
  const risks = buildRisks({ session, now, regime, breadth: breadth?.at(-1), filters: filters ?? [], verdicts: verdicts ?? [] });
  const sectorRows = (sectors ?? []).filter((s) => s.scheme === "SECTOR_INDEX");
  const leaders = sectorRows.slice(0, 5);
  const laggards = sectorRows.length > 8 ? sectorRows.slice(-3) : [];
  const buys = (h: Horizon) => (counts ?? []).filter((c) => c.horizon === h && BUY_CALLS.includes(c.recommendation)).reduce((a, c) => a + c.n, 0);
  const stocks = breadth?.at(-1)?.traded;

  return (
    <div className="grid gap-3 lg:grid-cols-12 lg:gap-4">
      <div className="lg:col-span-8">{regime ? <RegimeHero regime={regime} history={history ?? []} /> : <Panel title="Market regime"><Empty>No regime computed yet.</Empty></Panel>}</div>

      <Panel
        className="lg:col-span-4"
        title="Indices"
        aside={`Close ${formatDate(session, { year: false })}`}
        source="NSE index closes, end of day. SENSEX is not shown: no BSE data source is connected."
      >
        {indices?.length ? <IndexBoard series={indices} /> : <Empty>No index closes stored yet.</Empty>}
      </Panel>

      <Panel
        className="lg:col-span-8"
        title="Top ideas"
        aside={
          <Link href="/ideas" className="link">
            All {int(buys("SWING") + buys("POSITIONAL"))} buys
          </Link>
        }
        source={`Signals from the end-of-day analysis of ${formatDate(session)}, ordered by confidence. Confidence is how much of the evidence agrees, not a probability of profit. Long only, paper trading.`}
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
                <div className="px-4 pt-1 pb-1">
                  <h3 className="text-sm text-ink">
                    {HORIZON_LABEL[h]} <span className="font-sans font-normal text-ink-3">{HORIZON_SPAN[h]}</span>
                  </h3>
                  <p className={`text-2xs ${v.kind === "POSITIVE" ? "text-ink-3" : "text-warn"}`}>{v.text}</p>
                </div>
                {list?.length ? (
                  <ul>
                    {list.map((i) => (
                      <IdeaItem key={i.symbol} idea={i} />
                    ))}
                  </ul>
                ) : (
                  <Empty>No buy calls for this horizon today.</Empty>
                )}
              </div>
            );
          })}
        </div>
      </Panel>

      <Panel className="lg:col-span-4" title="Risks" source="Computed from the regime, breadth, hard filters and the latest backtest of each horizon.">
        <RiskList items={risks} />
      </Panel>

      <Panel
        className="lg:col-span-4"
        title="Sectors"
        aside={
          <Link href="/markets" className="link">
            All sectors
          </Link>
        }
        source="NSE sector indices ranked against Nifty 50; the bar is the 3-month return relative to Nifty 50."
      >
        {leaders.length ? (
          <>
            <SectorList rows={leaders} />
            {laggards.length ? (
              <>
                <p className="border-t border-line px-4 pt-2 pb-1 text-2xs text-ink-3">Weakest</p>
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
        title="Signal changes"
        aside={changes?.date ? `${int(changes.total)} on ${formatDate(changes.date, { year: false })}` : undefined}
        source="Every change of recommendation is kept in the signal log; first calls are not counted as changes."
      >
        {changes?.changes.length ? (
          <ul>
            {changes.changes.map((c) => (
              <ChangeItem key={c.id} c={c} />
            ))}
          </ul>
        ) : (
          <Empty>No recommendation changed on the latest session.</Empty>
        )}
      </Panel>

      <Panel
        className="lg:col-span-4"
        title="Unusual volume"
        source="Volume on the latest session against the stock's recent average, from the volume rules; thinly traded stocks left out. Change is close to close, adjusted for splits and bonuses."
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
        title="Breadth"
        aside={stocks ? `${int(stocks)} stocks` : undefined}
        source={`Computed from the stored closes, adjusted for splits and bonuses. Advances and declines from NSE when published for the session. Analysed ${formatIstTime(status.analyticsAt, true)}.`}
      >
        {breadth?.length ? <BreadthBlock points={breadth} exchange={exchange ?? null} /> : <Empty>No breadth computed yet.</Empty>}
      </Panel>

      <Panel
        className="lg:col-span-5"
        title="Paper record"
        source="New buys from the daily runs, played with the backtest's fill rules and costs (open: waiting for an entry or in a trade). Swing results take weeks to arrive, positional up to 12 weeks; the mean net return is shown from 30 closed trades."
      >
        <ForwardRecord groups={outcomes ?? []} />
      </Panel>
    </div>
  );
}
