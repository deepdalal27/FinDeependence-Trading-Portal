import type { ReactNode } from "react";
import type { CorporateActionRow, MacroRow, NewsItem } from "@/lib/server/queries";
import { dividendsLastYear } from "@/lib/corporate-actions";
import { NA, daysSince, formatDate, formatIstTime, formatNumber, price } from "@/lib/format";
import { CautionIcon } from "./icons";

const ADVERSE_LABEL: Record<string, string> = {
  FRAUD: "Reports fraud or accounting trouble",
  INSOLVENCY: "Reports insolvency proceedings",
  DEFAULT: "Reports a default",
  AUDITOR: "Reports auditor trouble",
  REGULATOR: "Reports a SEBI bar",
  RAID: "Reports a search or arrest",
  SUSPENSION: "Reports a trading suspension",
};

/** Where the headlines come from, with the citation GDELT asks for. */
export function NewsSource({ through }: { through: string | null | undefined }) {
  return (
    <>
      Headlines from Indian news sites, found by the{" "}
      <a href="https://www.gdeltproject.org/" target="_blank" rel="noopener noreferrer" className="link">
        GDELT Project
      </a>
      {through ? `; loaded up to ${formatIstTime(through, true)}` : ""}. Matched by name, so some are missed. Read the article before relying on a headline.
    </>
  );
}

/** Headlines, each opening its article on the publisher's site. `showSymbol`: say which stock each one names. */
export function NewsList({ items, showSymbol = false }: { items: NewsItem[]; showSymbol?: boolean }) {
  return (
    <ul>
      {items.map((n) => (
        <li key={n.id} className="border-t border-line px-4 py-2.5 first:border-t-0 sm:px-5">
          <a href={n.url} target="_blank" rel="noopener noreferrer nofollow" className="text-sm leading-5 text-ink hover:underline">
            {n.title}
          </a>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-2xs text-ink-3">
            {showSymbol && n.symbol ? (
              <a href={`/stock/${encodeURIComponent(n.symbol)}#news`} className="link font-medium text-ink-2">
                {n.symbol}
              </a>
            ) : null}
            <span>{n.outlet}</span>
            <span>{formatIstTime(n.publishedAt, true)}</span>
            {n.adverse ? (
              <span className="inline-flex items-center gap-1 text-warn">
                <CautionIcon />
                {ADVERSE_LABEL[n.adverse] ?? "Reports an adverse event"}
              </span>
            ) : null}
          </p>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- macro readings

const SOURCE_NAME: Record<string, string> = { ECB: "ECB", US_TREASURY: "US Treasury", EIA: "US EIA", BIS: "BIS, from the RBI and MoSPI" };

interface MacroSpec {
  series: string;
  label: string;
  show: (v: number) => string;
  /** How the month's change reads: in percent of the value, or in percentage points. */
  change: "pct" | "pp" | "since";
  /** What a rise tends to mean for Indian shares, in a few words. */
  note: string;
  /** Days after which the reading is old for its kind. */
  old: number;
}

const MACRO: MacroSpec[] = [
  { series: "USDINR", label: "Rupees per US dollar", show: (v) => `₹${formatNumber(v, 2)}`, change: "pct", note: "A rise is a weaker rupee: it helps exporters such as IT and pharma, and hurts importers.", old: 7 },
  { series: "BRENT_USD", label: "Brent crude", show: (v) => `$${formatNumber(v, 2)}`, change: "pct", note: "India imports most of its oil: a rise adds to costs and inflation.", old: 10 },
  { series: "US_10Y", label: "US 10-year yield", show: (v) => `${formatNumber(v, 2)}%`, change: "pp", note: "A rise tends to draw foreign money out of Indian shares.", old: 7 },
  { series: "US_2Y", label: "US 2-year yield", show: (v) => `${formatNumber(v, 2)}%`, change: "pp", note: "Follows what the US central bank is expected to do.", old: 7 },
  { series: "INDIA_REPO_RATE", label: "RBI repo rate", show: (v) => `${formatNumber(v, 2)}%`, change: "since", note: "The RBI's policy rate. This source lags by weeks, so a very recent change may be missing.", old: 21 },
  { series: "INDIA_CPI_YOY", label: "India inflation (CPI)", show: (v) => `${formatNumber(v, 1)}%`, change: "pp", note: "Consumer prices against a year before. The RBI aims for 4%.", old: 75 },
];

function changeText(m: MacroRow, spec: MacroSpec): ReactNode {
  if (spec.change === "since") return m.since ? `unchanged since ${formatDate(m.since)}` : NA;
  if (m.before == null) return NA;
  const d = spec.change === "pct" ? (m.value / m.before - 1) * 100 : m.value - m.before;
  const flat = Math.abs(d) < 0.005;
  return `${flat ? "" : d > 0 ? "▲ " : "▼ "}${formatNumber(Math.abs(d), spec.change === "pct" ? 1 : 2)}${spec.change === "pct" ? "%" : " pp"} in a month`;
}

/** The economy's main readings, each with its day and source: none of them is live. */
export function MacroTable({ rows }: { rows: MacroRow[] }) {
  return (
    <dl>
      {MACRO.flatMap((spec) => {
        const m = rows.find((r) => r.series === spec.series);
        if (!m) return [];
        const old = daysSince(m.date) > spec.old;
        return [
          <div key={spec.series} className="border-t border-line px-4 py-2.5 first:border-t-0 sm:px-5">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-sm text-ink-2">{spec.label}</dt>
              <dd className="num text-[15px] font-semibold text-ink">{spec.show(m.value)}</dd>
            </div>
            <dd className="flex flex-wrap items-baseline justify-between gap-x-3 text-2xs text-ink-3">
              <span className={old ? "text-warn" : undefined}>
                {spec.series === "INDIA_CPI_YOY" ? new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", month: "short", year: "numeric" }).format(new Date(`${m.date}T00:00:00Z`)) : formatDate(m.date)}, {SOURCE_NAME[m.source] ?? m.source}
                {old ? " (old reading)" : ""}
              </span>
              <span className="num">{changeText(m, spec)}</span>
            </dd>
            <dd className="mt-0.5 text-2xs text-ink-3">{spec.note}</dd>
          </div>,
        ];
      })}
    </dl>
  );
}

// ---------------------------------------------------------------- corporate actions

const ACTION_LABEL: Record<string, string> = { DIVIDEND: "Dividend", BONUS: "Bonus", SPLIT: "Split", RIGHTS: "Rights issue", DEMERGER: "Demerger", OTHER: "Other" };
const ACTION_EFFECT: Record<string, string> = {
  SPLIT: "Prices before this day are adjusted for it in the chart and the scores.",
  BONUS: "Prices before this day are adjusted for it in the chart and the scores.",
  DEMERGER: "Prices are not adjusted for it: a drop on this day may be the demerged business leaving, not a fall.",
  RIGHTS: "Prices are not adjusted for it.",
};

/** Every corporate action stored for a stock, newest first; the ones still ahead are marked. */
export function CorporateActions({ actions, close, asOf }: { actions: readonly CorporateActionRow[]; close: number | null; asOf: string }) {
  const list = [...actions].reverse();
  const scaled = actions.some((a) => (a.actionType === "SPLIT" || a.actionType === "BONUS") && a.exDate > `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4)}`);
  // a split or bonus within the year changes what one share is, so the year's dividends cannot simply be added up
  const year = scaled ? null : dividendsLastYear(actions, asOf);
  return (
    <div>
      {year && close ? (
        <p className="px-4 pb-3 text-sm text-ink-2 sm:px-5">
          Dividends of the last year: <span className="num font-semibold text-ink">{price(year.total)}</span> a share in {year.count} payment{year.count === 1 ? "" : "s"},{" "}
          <span className="num text-ink">{formatNumber((year.total / close) * 100, 1)}%</span> of the last close.
        </p>
      ) : null}
      <ul className="border-t border-line">
        {list.slice(0, 30).map((a) => (
          <li key={`${a.exDate}${a.purpose}`} className="flex gap-4 border-t border-line px-4 py-2.5 first:border-t-0 sm:px-5">
            <span className="num w-24 shrink-0 text-sm text-ink-2">{formatDate(a.exDate)}</span>
            <span className="min-w-0">
              <span className="text-sm text-ink">{ACTION_LABEL[a.actionType] ?? a.actionType}</span>
              {a.exDate > asOf ? <span className="ml-2 rounded-full border border-line-strong px-2 py-px text-2xs text-ink">Upcoming</span> : null}
              <span className="block text-xs text-ink-3">{a.purpose}</span>
              {ACTION_EFFECT[a.actionType] ? <span className="block text-2xs text-ink-3">{ACTION_EFFECT[a.actionType]}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
