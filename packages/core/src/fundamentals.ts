/**
 * Provider-independent fundamentals model. Adapters (Upstox's fundamentals API, StockScans, exchange XBRL filings)
 * normalise into these shapes; the fundamental engine in @fd/quant reads only these.
 *
 * Units: ₹ crore for amounts, ₹ for EPS, percent for percentages, absolute counts for shares.
 * A value the source did not publish is `null`, never 0. Cash-flow lines keep the source's signs
 * (outflows negative), e.g. `fixedAssetsPurchased` = -1,480 means ₹1,480 Cr spent on capex.
 */
import { z } from "zod";
import { Provenance, isoDate, nullableNum } from "./schemas.js";
import { addDays, type IsoDate } from "./time.js";

export const STATEMENT_FIELDS = [
  // Profit and loss
  "revenue",
  "interestExpended", // lenders: interest paid on deposits and borrowings
  "expenses",
  "employeeCost",
  "materialCost",
  "manufacturingCost",
  "operatingProfit", // EBITDA: before other income, depreciation, interest and tax
  "financingProfit", // lenders: revenue - interest expended - expenses
  "otherIncome", // as the source prints it: includes exceptional items where they exist
  "exceptionalItems", // the exceptional part of other income, when the source breaks it out
  "interest", // finance cost of non-lenders
  "depreciation",
  "pbt",
  "tax",
  "pat",
  "eps",
  // Balance sheet (closing balances)
  "equityCapital",
  "reserves",
  "totalEquity", // shareholders' equity, minority interest included, when the source gives only the total
  "deposits",
  "totalBorrowings", // includes lease liabilities where the source reports them
  "shortTermBorrowings",
  "longTermBorrowings",
  "leaseLiabilities",
  "currentLiabilities",
  "tradePayables",
  "nonCurrentLiabilities",
  "otherLiabilities",
  "totalLiabilities", // liabilities plus equity: equals total assets
  "currentAssets",
  "inventories",
  "receivables",
  "cash",
  "otherCurrentAssets",
  "nonCurrentAssets",
  "ppe",
  "cwip",
  "fixedAssets",
  "investments",
  "advances",
  "otherAssets",
  "totalAssets",
  // Cash flow (source signs)
  "cfo",
  "taxPaid",
  "workingCapitalChanges",
  "cfi",
  "fixedAssetsPurchased",
  "fixedAssetsSold",
  "investmentsPurchased",
  "investmentsSold",
  "interestReceived",
  "dividendsReceived",
  "cff",
  "interestPaid",
  "dividendsPaid",
  "netCashFlow",
] as const;
export type StatementField = (typeof STATEMENT_FIELDS)[number];
export type StatementValues = Record<StatementField, number | null>;

export function emptyStatementValues(): StatementValues {
  return Object.fromEntries(STATEMENT_FIELDS.map((f) => [f, null])) as StatementValues;
}

export const PeriodKind = z.enum(["FY", "TTM", "Q"]);
export type PeriodKind = z.infer<typeof PeriodKind>;

export const StatementPeriod = z.object({
  /** As the source prints it: "FY26", "Dec'25", "Q2 FY27", "TTM". */
  label: z.string(),
  kind: PeriodKind,
  /** Last day of the period; null for TTM. */
  periodEnd: isoDate.nullable(),
  values: z.record(z.enum(STATEMENT_FIELDS), nullableNum),
  /** Ratios and subtotals the source printed (e.g. "OPM %", "Free Cash Flow"); kept for reconciliation only. */
  reported: z.record(z.string(), nullableNum),
});
export type StatementPeriod = z.infer<typeof StatementPeriod>;

export const StatementBasis = z.enum(["CONSOLIDATED", "STANDALONE"]);
export type StatementBasis = z.infer<typeof StatementBasis>;

/** Lenders and insurers publish different statements; the engine changes its metrics accordingly. */
export const CompanyLayout = z.enum(["INDUSTRIAL", "BANK", "NBFC", "INSURER"]);
export type CompanyLayout = z.infer<typeof CompanyLayout>;

export const CompanyStatements = z.object({
  symbol: z.string(),
  companyName: z.string().nullable(),
  sourceKey: z.string().nullable(),
  layout: CompanyLayout,
  basis: StatementBasis,
  frequency: z.enum(["ANNUAL", "QUARTERLY"]),
  /** Oldest first. A TTM column, when present, comes last. */
  periods: z.array(StatementPeriod),
  provenance: Provenance,
});
export type CompanyStatements = z.infer<typeof CompanyStatements>;

export const ShareholdingQuarter = z.object({
  label: z.string(),
  periodEnd: isoDate.nullable(),
  promoterPct: nullableNum,
  fiiPct: nullableNum,
  diiPct: nullableNum,
  governmentPct: nullableNum,
  publicPct: nullableNum,
  shareholders: nullableNum,
});
export type ShareholdingQuarter = z.infer<typeof ShareholdingQuarter>;

export const ShareholdingPattern = z.object({
  symbol: z.string(),
  /** Oldest first. */
  quarters: z.array(ShareholdingQuarter),
  /** Pledged shares as % of promoter shares. Null when the source gives no pledge line. */
  pledge: z.object({ nowPct: nullableNum, quarterAgoPct: nullableNum, yearAgoPct: nullableNum }),
  provenance: Provenance,
});
export type ShareholdingPattern = z.infer<typeof ShareholdingPattern>;

export const AssetQualityQuarter = z.object({
  label: z.string(),
  periodEnd: isoDate.nullable(),
  nimPct: nullableNum,
  gnpaPct: nullableNum,
  nnpaPct: nullableNum,
  casaPct: nullableNum,
  carPct: nullableNum,
});
export type AssetQualityQuarter = z.infer<typeof AssetQualityQuarter>;

export const LenderAssetQuality = z.object({
  symbol: z.string(),
  basis: StatementBasis,
  /** Oldest first. */
  quarters: z.array(AssetQualityQuarter),
  provenance: Provenance,
});
export type LenderAssetQuality = z.infer<typeof LenderAssetQuality>;

/** Point-in-time company facts that are not in the statements (share count, classification, result dates). */
export const CompanySnapshot = z.object({
  symbol: z.string(),
  companyName: z.string().nullable(),
  sector: z.string().nullable(),
  industry: z.string().nullable(),
  /** Absolute number of equity shares, as of retrieval. */
  sharesOutstanding: nullableNum,
  /** As the source reports them: NOT adjusted for later bonus issues or splits. */
  sharesOneYearBack: nullableNum,
  sharesTwoYearsBack: nullableNum,
  marketCapCr: nullableNum,
  closePrice: nullableNum,
  /** Dividend for the latest fiscal year, ₹ crore. */
  dividendCr: nullableNum,
  pledgedPct: nullableNum,
  lastResultDate: isoDate.nullable(),
  nextResultDate: isoDate.nullable(),
  /** The source's own valuation history and industry context. */
  peMedian3y: nullableNum,
  peMedian5y: nullableNum,
  peMedian10y: nullableNum,
  industryPeMedian: nullableNum,
  /** Every metric the source returned, as printed (numbers parsed). */
  metrics: z.record(z.string(), z.union([z.number(), z.string(), z.null()])),
  provenance: Provenance,
});
export type CompanySnapshot = z.infer<typeof CompanySnapshot>;

export const PeerRow = z.object({
  name: z.string(),
  sourceKey: z.string().nullable(),
  isSubject: z.boolean(),
  marketCapCr: nullableNum,
  pe: nullableNum,
  pb: nullableNum,
  evEbitda: nullableNum,
  revenueGrowthTtmPct: nullableNum,
  revenueCagr3yPct: nullableNum,
  patCagr3yPct: nullableNum,
  opmPct: nullableNum,
  rocePct: nullableNum,
  roePct: nullableNum,
  debtToEquity: nullableNum,
  return1yPct: nullableNum,
});
export type PeerRow = z.infer<typeof PeerRow>;

export const PeerComparison = z.object({
  symbol: z.string(),
  /** The peer group's industry as the source names it. */
  industry: z.string().nullable(),
  rows: z.array(PeerRow),
  /** The source's own peer-median row. */
  median: PeerRow.nullable(),
  provenance: Provenance,
});
export type PeerComparison = z.infer<typeof PeerComparison>;

/** Everything the fundamental engine can use for one company. Any part may be missing. */
export const FundamentalsBundle = z.object({
  symbol: z.string(),
  annual: CompanyStatements.nullable(),
  quarterly: CompanyStatements.nullable(),
  snapshot: CompanySnapshot.nullable(),
  shareholding: ShareholdingPattern.nullable(),
  assetQuality: LenderAssetQuality.nullable(),
  peers: PeerComparison.nullable(),
});
export type FundamentalsBundle = z.infer<typeof FundamentalsBundle>;

/**
 * The date by which a period's results must be public under SEBI LODR Regulation 33: 45 days after a quarter,
 * 60 days after the fiscal year (whose fourth quarter is published with the annual results). The engine treats a
 * period as unknown before this date, so point-in-time analysis cannot see results early.
 */
export function resultsDeadline(periodEnd: IsoDate, kind: PeriodKind, fiscalYearEndMonth = 3): IsoDate {
  const yearEnd = kind === "FY" || Number(periodEnd.slice(5, 7)) === fiscalYearEndMonth;
  return addDays(periodEnd, yearEnd ? 60 : 45);
}

/** Shareholding patterns are filed within 21 days of the quarter end (LODR Regulation 31). */
export function shareholdingDeadline(periodEnd: IsoDate): IsoDate {
  return addDays(periodEnd, 21);
}

/** A corporate action that changes the share count without changing ownership (bonus issue, split). */
export interface ShareAction {
  exDate: IsoDate;
  /** Price multiplier, as in CorporateAction: 0.5 for a 1:1 bonus or a 2-for-1 split. */
  adjustmentFactor: number;
  actionType?: string;
}

const COUNT_CHANGING = new Set(["BONUS", "SPLIT"]);

/** Bonus issues and splits only (or every action when the caller gave no types). */
export function shareCountActions(actions: readonly ShareAction[]): ShareAction[] {
  return actions.filter((a) => a.adjustmentFactor > 0 && a.adjustmentFactor !== 1 && (a.actionType == null || COUNT_CHANGING.has(a.actionType)));
}

/**
 * Multiplier that converts a per-share figure on `from`'s share basis to `to`'s basis.
 * A 1:1 bonus between the dates halves EPS: 0.5. Going backwards in time inverts it.
 */
export function perShareBasisFactor(from: IsoDate, to: IsoDate, actions: readonly ShareAction[]): number {
  let f = 1;
  for (const a of shareCountActions(actions)) {
    if (from < a.exDate && a.exDate <= to) f *= a.adjustmentFactor;
    else if (to < a.exDate && a.exDate <= from) f /= a.adjustmentFactor;
  }
  return f;
}
