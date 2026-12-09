/**
 * Point-in-time view of a company's fundamentals. With `asOf`, a period counts only once its results were
 * due under SEBI LODR (45 days after a quarter, 60 after the fiscal year), so analysis as of a past date
 * never sees results published later. Without `asOf`, everything in the bundle is used.
 *
 * Limitation: sources restate history (mergers, Ind AS changes); this view is point-in-time in *timing*,
 * not "as first reported".
 */
import {
  emptyStatementValues,
  istDate,
  resultsDeadline,
  shareholdingDeadline,
  type AssetQualityQuarter,
  type CompanyLayout,
  type CompanySnapshot,
  type FundamentalsBundle,
  type IsoDate,
  type PeerComparison,
  type ShareholdingPattern,
  type ShareholdingQuarter,
  type StatementBasis,
  type StatementField,
  type StatementPeriod,
  type StatementValues,
} from "@fd/core";

export interface FiscalPeriod {
  label: string;
  periodEnd: IsoDate;
  v: StatementValues;
}

export interface TrailingYear {
  label: string;
  v: StatementValues;
  /** quarters: summed from the last four quarters; reported: the source's TTM column; fiscal-year: latest FY as a stand-in. */
  source: "quarters" | "reported" | "fiscal-year";
}

export interface FundamentalView {
  symbol: string;
  layout: CompanyLayout;
  basis: StatementBasis;
  asOf: IsoDate | null;
  fiscalYearEndMonth: number;
  /** Fiscal years whose results were public by `asOf`, oldest first. */
  years: FiscalPeriod[];
  /** Quarters whose results were public by `asOf`, oldest first. */
  quarters: FiscalPeriod[];
  ttm: TrailingYear | null;
  /** The four quarters before the TTM window, summed; for trailing growth. */
  ttmYearAgo: StatementValues | null;
  shareholding: ShareholdingQuarter[];
  pledge: ShareholdingPattern["pledge"] | null;
  assetQuality: AssetQualityQuarter[];
  /** Retrieval-time facts (share count, sector); null when `asOf` is well before they were retrieved. */
  snapshot: CompanySnapshot | null;
  peers: PeerComparison | null;
  snapshotDate: IsoDate | null;
}

/** Flow lines that add up across quarters. Balance-sheet and cash-flow lines are annual only. */
export const FLOW_FIELDS: readonly StatementField[] = [
  "revenue", "interestExpended", "expenses", "employeeCost", "materialCost", "manufacturingCost", "operatingProfit",
  "financingProfit", "otherIncome", "exceptionalItems", "interest", "depreciation", "pbt", "tax", "pat", "eps",
];

const monthIndex = (d: IsoDate) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;

/** True when each period ends three months after the one before it. */
export function consecutiveQuarters(qs: readonly FiscalPeriod[]): boolean {
  for (let i = 1; i < qs.length; i++) if (monthIndex(qs[i]!.periodEnd) - monthIndex(qs[i - 1]!.periodEnd) !== 3) return false;
  return true;
}

export function sumQuarters(qs: readonly FiscalPeriod[]): StatementValues {
  const out = emptyStatementValues();
  for (const f of FLOW_FIELDS) {
    let s = 0;
    let ok = true;
    for (const q of qs) {
      const x = q.v[f];
      if (x == null) {
        ok = false;
        break;
      }
      s += x;
    }
    out[f] = ok ? Math.round(s * 1e6) / 1e6 : null;
  }
  return out;
}

const SNAPSHOT_TOLERANCE_DAYS = 7;

export function buildView(bundle: FundamentalsBundle, asOf: IsoDate | null = null): FundamentalView {
  const annual = bundle.annual;
  const fyPeriods = (annual?.periods ?? []).filter((p): p is StatementPeriod & { periodEnd: IsoDate } => p.kind === "FY" && p.periodEnd != null);
  const fiscalYearEndMonth = fyPeriods.length ? Number(fyPeriods.at(-1)!.periodEnd.slice(5, 7)) : 3;
  const known = (end: IsoDate, kind: "FY" | "Q") => asOf == null || resultsDeadline(end, kind, fiscalYearEndMonth) <= asOf;

  const years = fyPeriods.filter((p) => known(p.periodEnd, "FY")).map((p) => ({ label: p.label, periodEnd: p.periodEnd, v: p.values }));
  const quarters = (bundle.quarterly?.periods ?? [])
    .filter((p): p is StatementPeriod & { periodEnd: IsoDate } => p.kind === "Q" && p.periodEnd != null && known(p.periodEnd, "Q"))
    .map((p) => ({ label: p.label, periodEnd: p.periodEnd, v: p.values }));

  const snapshotDate = bundle.snapshot ? istDate(new Date(bundle.snapshot.provenance.retrievedAt)) : null;
  const retrievedBy = (d: IsoDate | null) => asOf == null || (d != null && daysBetween(asOf, d) <= SNAPSHOT_TOLERANCE_DAYS);
  const reportedTtm = (annual?.periods ?? []).find((p) => p.kind === "TTM") ?? null;
  const annualDate = annual ? istDate(new Date(annual.provenance.retrievedAt)) : null;

  let ttm: TrailingYear | null = null;
  let ttmYearAgo: StatementValues | null = null;
  const last4 = quarters.slice(-4);
  if (last4.length === 4 && consecutiveQuarters(last4)) {
    ttm = { label: `TTM to ${last4.at(-1)!.label}`, v: sumQuarters(last4), source: "quarters" };
    const prior4 = quarters.slice(-8, -4);
    if (prior4.length === 4 && consecutiveQuarters(quarters.slice(-8))) ttmYearAgo = sumQuarters(prior4);
  } else if (reportedTtm && retrievedBy(annualDate)) {
    ttm = { label: "TTM", v: reportedTtm.values, source: "reported" };
  } else if (years.length) {
    ttm = { label: years.at(-1)!.label, v: years.at(-1)!.v, source: "fiscal-year" };
  }

  const holdings = bundle.shareholding;
  const shareholding = (holdings?.quarters ?? []).filter((q) => asOf == null || (q.periodEnd != null && shareholdingDeadline(q.periodEnd) <= asOf));
  const pledgeKnown = holdings && retrievedBy(istDate(new Date(holdings.provenance.retrievedAt)));

  return {
    symbol: bundle.symbol,
    layout: annual?.layout ?? "INDUSTRIAL",
    basis: annual?.basis ?? "CONSOLIDATED",
    asOf,
    fiscalYearEndMonth,
    years,
    quarters,
    ttm,
    ttmYearAgo,
    shareholding,
    pledge: pledgeKnown ? holdings.pledge : null,
    assetQuality: (bundle.assetQuality?.quarters ?? []).filter(
      (q) => asOf == null || (q.periodEnd != null && resultsDeadline(q.periodEnd, "Q", fiscalYearEndMonth) <= asOf),
    ),
    snapshot: bundle.snapshot && retrievedBy(snapshotDate) ? bundle.snapshot : null,
    peers: bundle.peers && retrievedBy(istDate(new Date(bundle.peers.provenance.retrievedAt))) ? bundle.peers : null,
    snapshotDate,
  };
}

function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export const latest = (v: FundamentalView): FiscalPeriod | null => v.years.at(-1) ?? null;

/** The fiscal year exactly `n` years before the latest one (null if that year is missing). */
export function yearsBack(v: FundamentalView, n: number): FiscalPeriod | null {
  const last = latest(v);
  if (!last) return null;
  const target = monthIndex(last.periodEnd) - 12 * n;
  return v.years.find((y) => monthIndex(y.periodEnd) === target) ?? null;
}

/** The fiscal year just before `p`, if present. */
export function priorYear(v: FundamentalView, p: FiscalPeriod): FiscalPeriod | null {
  const target = monthIndex(p.periodEnd) - 12;
  return v.years.find((y) => monthIndex(y.periodEnd) === target) ?? null;
}

/** The last `n` fiscal years (fewer when the history is shorter). */
export const lastYears = (v: FundamentalView, n: number): FiscalPeriod[] => v.years.slice(-n);

/** Shareholders' equity: equity capital + reserves, or the total when the source reports only that. */
export const equityOf = (x: StatementValues): number | null =>
  x.equityCapital != null && x.reserves != null ? x.equityCapital + x.reserves : (x.totalEquity ?? null);
