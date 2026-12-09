import type { Metadata } from "next";
import { BreadthBlock } from "@/components/market";
import { IndexTable, MoverList, SectorTable, TrendScores } from "@/components/markets";
import { Empty, PageHeader, Panel } from "@/components/Panel";
import { Info } from "@/components/Term";
import { NoDatabase, NoSession } from "@/components/states";
import { formatDate } from "@/lib/format";
import { loadBreadth, loadExchangeBreadth, loadIndexTable, loadMovers, loadRegime, loadSectors, loadStatus } from "@/lib/server/data";

export const metadata: Metadata = { title: "Markets" };
export const revalidate = 3600;

const BROAD = [
  "Nifty 50",
  "Nifty Next 50",
  "Nifty 100",
  "Nifty 200",
  "Nifty 500",
  "Nifty Total Market",
  "NIFTY LargeMidcap 250",
  "Nifty Midcap 150",
  "NIFTY Midcap 100",
  "Nifty Midcap 50",
  "Nifty MidSmallcap 400",
  "Nifty Smallcap 250",
  "NIFTY Smallcap 100",
  "Nifty Smallcap 50",
  "Nifty Microcap 250",
  "India VIX",
];

export default async function MarketsPage() {
  const status = await loadStatus();
  if (!status) return <NoDatabase />;
  if (!status.session) return <NoSession />;
  const [indices, movers, sectors, breadth, exchange, regime] = await Promise.all([
    loadIndexTable(),
    loadMovers(10),
    loadSectors(),
    loadBreadth(250),
    loadExchangeBreadth(),
    loadRegime(),
  ]);
  const all = indices ?? [];
  const broad = BROAD.map((n) => all.find((r) => r.name === n)).filter((r): r is NonNullable<typeof r> => !!r);
  const others = all.filter((r) => !BROAD.includes(r.name));
  const scheme = (s: string) => (sectors ?? []).filter((r) => r.scheme === s);
  const trends = regime
    ? [regime.report.trend, ...(regime.report.others ?? [])].filter(Boolean).map((t) => ({ name: t.name, score: t.score, close: t.close }))
    : [];
  const session = status.session;

  return (
    <div className="space-y-4 lg:space-y-5">
      <PageHeader
        title="Markets"
        lede={`How the indices, sectors and stocks did up to the close of ${formatDate(session, { weekday: true })}. NSE only: SENSEX and other BSE indices are not shown, as no BSE data source is connected.`}
      />
      <div className="grid items-start gap-4 lg:grid-cols-12 lg:gap-5">
        <Panel
          className="lg:col-span-7"
          title="Broad indices"
          source="NSE index closes. A month is 21 sessions, three months 63, a year 250. India VIX measures expected volatility, so its changes are not coloured as gains or losses."
        >
          {broad.length ? <IndexTable rows={broad} /> : <Empty>No index closes stored yet.</Empty>}
        </Panel>
        <div className="space-y-4 lg:col-span-5 lg:space-y-5">
          <Panel title="Trend scores" info={<Info k="trend" />} lede="How firmly each index is rising, out of 100: 60 or more reads as rising, 40 or less as falling." source="Share of six trend rules that read bullish (averages, their slope, ADX direction, 3-month return). The market mood uses Nifty 50's.">
            {trends.length ? <TrendScores items={trends} /> : <Empty>No regime computed yet.</Empty>}
          </Panel>
          <Panel title="Participation, one year" info={<Info k="participation" />} source="Computed from the stored closes, adjusted for splits and bonuses.">
            {breadth?.length ? <BreadthBlock points={breadth} exchange={exchange ?? null} /> : <Empty>No participation figures computed yet.</Empty>}
          </Panel>
        </div>
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-2 lg:gap-5">
        <Panel title="Biggest rises" aside={formatDate(session, { year: false })} source="Stocks that traded at least ₹1 crore; close to close, adjusted for splits and bonuses.">
          {movers?.up.length ? <MoverList rows={movers.up} /> : <Empty>No rises among liquid stocks.</Empty>}
        </Panel>
        <Panel title="Biggest falls" aside={formatDate(session, { year: false })} source="Same stocks and method.">
          {movers?.down.length ? <MoverList rows={movers.down} /> : <Empty>No falls among liquid stocks.</Empty>}
        </Panel>
      </div>

      <Panel title="Sector indices" info={<Info k="sectorRotation" />} lede="Each NSE sector against Nifty 50, strongest first. Leading sectors are beating the market and gaining." source="NSE sector indices ranked against Nifty 50 with a relative-rotation model: RS ratio and RS momentum above 100 mean outperforming and gaining.">
        {scheme("SECTOR_INDEX").length ? <SectorTable rows={scheme("SECTOR_INDEX")} /> : <Empty>No sector ranking computed yet.</Empty>}
      </Panel>
      <Panel title="Sectors from their stocks" source="Equal-weight composites of the stocks NSE puts in each sector, computed here from stored closes against the same composite of every classified stock. Computed, not official.">
        {scheme("SECTOR_EQUAL_WEIGHT").length ? <SectorTable rows={scheme("SECTOR_EQUAL_WEIGHT")} composite /> : <Empty>No composites computed yet.</Empty>}
      </Panel>
      {scheme("THEMATIC_INDEX").length ? (
        <Panel title="Thematic indices" source="NSE thematic indices against Nifty 50, same model.">
          <SectorTable rows={scheme("THEMATIC_INDEX")} />
        </Panel>
      ) : null}
      {others.length ? (
        <Panel title="Sectoral and thematic index returns" source="NSE index closes.">
          <IndexTable rows={others} />
        </Panel>
      ) : null}
    </div>
  );
}
