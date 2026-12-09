/**
 * Turns the statement lines read from a company's filings into the provider-independent fundamentals bundle the
 * engine in @fd/quant reads (the same shapes the StockScans adapter produces), and packs it for storage.
 *
 * Choices (each documented where it is made):
 *  - One basis per company: consolidated when the company files consolidated results that are not older than its
 *    standalone ones by more than a year, otherwise standalone. Banks' asset-quality ratios come from their
 *    standalone results either way (consolidated results do not carry them).
 *  - Fiscal years come from the fourth-quarter (annual) filings: profit and loss for the year, the year's cash flow,
 *    and the balance sheet at the year end. Quarters come from each filing's own quarter; a fourth quarter that
 *    was filed only as part of the year is the year less the nine months (flow lines only).
 *  - EPS is restated to the share basis at assembly for bonus issues and splits after each filing (Ind AS 33
 *    restates a period's EPS only in later filings, which are not read for that period).
 *  - The share count is paid-up equity capital ÷ face value from the latest filing, restated likewise.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import {
  addDays, addMonths, emptyStatementValues, istDate, perShareBasisFactor, STATEMENT_FIELDS,
  type AssetQualityQuarter, type CompanyLayout, type CompanySnapshot, type CompanyStatements, type FundamentalsBundle, type IsoDate,
  type Provenance, type ShareAction, type ShareholdingPattern, type ShareholdingQuarter, type StatementBasis, type StatementPeriod,
} from "@fd/core";
import type { FilingListing } from "./client.js";
import type { FiledPeriod, LenderRatios, ParsedResult, StatementLines } from "./results.js";

/** Bump when the assembly changes, so every stored bundle is assembled again. */
export const ASSEMBLER_VERSION = 1;

export type FilingPeriodKind = "Q" | "H1" | "9M" | "FY";

export interface PeriodExtra {
  format: FilingListing["format"];
  audited: boolean | null;
  /** Paid-up equity capital ÷ face value at the period end (the filing's share basis). */
  shares: number | null;
  faceValue: number | null;
  /** Profit including non-controlling interests, ₹ crore (`values.pat` is the owners' share when filed). */
  patTotal: number | null;
  /** Banks' ratios, percent. */
  lender: LenderRatios | null;
  /** Codes of the checks the filing did not pass (warnings: a filing with an error is not stored). */
  issues: string[];
}

/** One period of one company's statements as stored (table financial_periods). */
export interface PeriodRecord {
  basis: StatementBasis;
  kind: FilingPeriodKind;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  layout: CompanyLayout;
  fiscalYearEnd: IsoDate | null;
  /** When the market first saw the period's results. */
  filedAt: string | null;
  xbrlUrl: string;
  values: StatementLines;
  extra: PeriodExtra;
}

export interface FilingPeriodRow extends PeriodRecord {
  symbol: string;
}

const kindOf = (months: number): FilingPeriodKind | null => (months === 3 ? "Q" : months === 6 ? "H1" : months === 9 ? "9M" : months === 12 ? "FY" : null);

/**
 * The periods one filing adds: its quarter, and its year to date when that is a longer period (half year, nine
 * months, the fiscal year). The balance sheet and the cash flow go with the year to date.
 */
export function periodsFromFiling(listing: Pick<FilingListing, "symbol" | "format" | "basis" | "filedAt" | "xbrl" | "audited">, parsed: ParsedResult): FilingPeriodRow[] {
  const basis = parsed.basis ?? listing.basis;
  const extra: PeriodExtra = {
    format: listing.format,
    audited: parsed.audited ?? listing.audited,
    shares: parsed.shares,
    faceValue: parsed.faceValue,
    patTotal: null,
    lender: parsed.lender,
    issues: [...new Set(parsed.issues.map((i) => i.code))],
  };
  const row = (p: FiledPeriod, kind: FilingPeriodKind, values: StatementLines): FilingPeriodRow => ({
    symbol: listing.symbol, basis, kind, periodStart: p.start, periodEnd: p.end, layout: parsed.layout, fiscalYearEnd: parsed.fiscalYearEnd,
    filedAt: listing.filedAt, xbrlUrl: listing.xbrl, values, extra: { ...extra, patTotal: p.patTotal },
  });
  const out: FilingPeriodRow[] = [];
  const cur = parsed.current;
  const ytd = parsed.yearToDate;
  const sameAsCurrent = !ytd || (cur != null && ytd.start === cur.start && ytd.end === cur.end);
  if (cur) {
    const k = kindOf(cur.months);
    if (k) out.push(row(cur, k, { ...cur.values, ...(sameAsCurrent && parsed.balanceSheet?.date === cur.end ? parsed.balanceSheet.values : {}) }));
  }
  if (!sameAsCurrent && ytd) {
    const k = kindOf(ytd.months);
    if (k) out.push(row(ytd, k, { ...ytd.values, ...(parsed.balanceSheet?.date === ytd.end ? parsed.balanceSheet.values : {}) }));
  }
  return out;
}

// ------------------------------------------------------------------ assembly

export interface ShareholdingRecord {
  periodEnd: IsoDate;
  filedAt: string | null;
  promoterPct: number | null;
  publicPct: number | null;
  fiiPct: number | null;
  diiPct: number | null;
  governmentPct: number | null;
  shareholders: number | null;
  totalShares: number | null;
}

export interface PledgeRecord {
  asOf: IsoDate;
  promoterPledgedPct: number | null;
  promoterPct: number | null;
  allPledgedPct: number | null;
  totalShares: number | null;
  retrievedAt: string;
}

export interface AssembleInput {
  symbol: string;
  companyName: string | null;
  sector: string | null;
  industry: string | null;
  periods: readonly PeriodRecord[];
  shareholding: readonly ShareholdingRecord[];
  pledges: readonly PledgeRecord[];
  /** Bonus issues and splits (price multipliers, as stored for adjusting prices). */
  actions: readonly ShareAction[];
  /** Assembly time: the bundle's retrieval time, and the share basis of its EPS and share count. */
  now: Date;
  runId?: string | null;
}

export interface AssembledBundle {
  bundle: FundamentalsBundle;
  basis: StatementBasis | null;
  layout: CompanyLayout | null;
  /** End of the latest period in the bundle's statements. */
  latestPeriod: IsoDate | null;
  /** What the assembly left out or derived, for the run's log and data-quality record. */
  notes: string[];
}

/** Fiscal years kept (8 covers 5-year growth with room) and quarters (12: TTM, a year earlier and the trend). */
export const BUNDLE_YEARS = 8;
export const BUNDLE_QUARTERS = 12;
/** Shareholding quarters kept. */
export const BUNDLE_HOLDING_QUARTERS = 12;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthIndex = (d: IsoDate) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
const monthLabel = (d: IsoDate) => `${MONTHS[Number(d.slice(5, 7)) - 1]}'${d.slice(2, 4)}`;
/** "FY24" for a year ending in March (the Indian default), else the month: "Dec'24". */
export const fiscalYearLabel = (end: IsoDate) => (end.slice(5, 7) === "03" ? `FY${end.slice(2, 4)}` : monthLabel(end));
export const quarterLabel = monthLabel;

/** Flow lines that add up over periods (a fourth quarter can be derived as the year less nine months). */
const FLOW: ReadonlyArray<keyof StatementLines> = [
  "revenue", "interestExpended", "expenses", "employeeCost", "materialCost", "manufacturingCost", "operatingProfit", "financingProfit", "otherIncome",
  "exceptionalItems", "interest", "depreciation", "pbt", "tax", "pat", "eps",
];

/** The basis the bundle uses: consolidated unless the company's consolidated results stopped more than a year before its standalone ones. */
export function chooseBasis(periods: readonly Pick<PeriodRecord, "basis" | "kind" | "periodEnd">[]): StatementBasis | null {
  const latest = (b: StatementBasis) => periods.filter((p) => p.basis === b && (p.kind === "Q" || p.kind === "FY")).map((p) => p.periodEnd).sort().at(-1) ?? null;
  const c = latest("CONSOLIDATED");
  const s = latest("STANDALONE");
  if (!c) return s ? "STANDALONE" : null;
  if (!s) return "CONSOLIDATED";
  return c >= addMonths(s, -12) ? "CONSOLIDATED" : "STANDALONE";
}

const filedDateOf = (p: Pick<PeriodRecord, "filedAt" | "periodEnd" | "kind">): IsoDate =>
  p.filedAt ? istDate(new Date(p.filedAt)) : addDays(p.periodEnd, p.kind === "FY" ? 60 : 45);

export function assembleBundle(input: AssembleInput): AssembledBundle {
  const notes: string[] = [];
  const nowIso = input.now.toISOString();
  const today = istDate(input.now);
  const basis = chooseBasis(input.periods);
  const mine = basis ? input.periods.filter((p) => p.basis === basis) : [];
  const layout = (mine.slice().sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)).at(-1)?.layout ?? null) as CompanyLayout | null;
  const provenance = (tool: string): Provenance => ({ source: "NSE_FILINGS", tool, retrievedAt: nowIso, exchangeTimestamp: null, ingestionRunId: input.runId ?? null });

  const toPeriod = (p: PeriodRecord, kind: "FY" | "Q", label: string, derived = false): StatementPeriod => {
    const values = emptyStatementValues();
    for (const f of STATEMENT_FIELDS) {
      const x = p.values[f];
      if (x != null && Number.isFinite(x)) values[f] = x;
    }
    const reported: Record<string, number | null> = {};
    if (values.eps != null) {
      const factor = perShareBasisFactor(filedDateOf(p), today, input.actions);
      if (factor !== 1) {
        reported["EPS as filed"] = values.eps;
        values.eps = Math.round(values.eps * factor * 1e4) / 1e4;
      }
    }
    if (p.extra.patTotal != null && values.pat != null && Math.abs(p.extra.patTotal - values.pat) > 1e-9) reported["Profit incl. non-controlling interests"] = p.extra.patTotal;
    if (derived) reported["Derived: fiscal year less nine months"] = 1;
    return { label, kind, periodEnd: p.periodEnd, values, reported };
  };

  // ---- fiscal years ----
  const fy = latestByEnd(mine.filter((p) => p.kind === "FY")).slice(-BUNDLE_YEARS);
  const annualPeriods = fy.map((p) => toPeriod(p, "FY", fiscalYearLabel(p.periodEnd)));

  // ---- quarters (a missing fourth quarter = the year less its nine months) ----
  const quarters = new Map(latestByEnd(mine.filter((p) => p.kind === "Q")).map((p) => [p.periodEnd, { p, derived: false }]));
  const nineMonths = new Map(mine.filter((p) => p.kind === "9M").map((p) => [p.periodEnd, p]));
  for (const y of fy) {
    if (quarters.has(y.periodEnd)) continue;
    const nine = nineMonths.get(lastDayOfMonth(monthIndex(y.periodEnd) - 3));
    if (!nine || nine.periodStart !== y.periodStart) continue;
    const values: StatementLines = {};
    for (const f of FLOW) {
      const a = y.values[f];
      const b = nine.values[f];
      if (a != null && b != null) values[f] = Math.round((a - b) * 1e4) / 1e4;
    }
    if (values.revenue == null) continue;
    quarters.set(y.periodEnd, {
      p: { ...y, kind: "Q", periodStart: lastDayOfMonth(monthIndex(y.periodEnd) - 2, 1), values, extra: { ...y.extra, patTotal: null } },
      derived: true,
    });
    notes.push(`fourth quarter to ${y.periodEnd} derived as the year less nine months`);
  }
  const qList = [...quarters.values()].sort((a, b) => a.p.periodEnd.localeCompare(b.p.periodEnd)).slice(-BUNDLE_QUARTERS);
  const quarterPeriods = qList.map(({ p, derived }) => toPeriod(p, "Q", quarterLabel(p.periodEnd), derived));

  const statements = (frequency: "ANNUAL" | "QUARTERLY", periods: StatementPeriod[]): CompanyStatements | null =>
    periods.length && basis && layout
      ? { symbol: input.symbol, companyName: input.companyName, sourceKey: null, layout, basis, frequency, periods, provenance: provenance("results and integrated filings (XBRL)") }
      : null;
  const annual = statements("ANNUAL", annualPeriods);
  const quarterly = statements("QUARTERLY", quarterPeriods);
  if (!annual) notes.push("no fiscal-year results");

  // ---- share counts, restated to the share basis today ----
  const withShares = mine.filter((p) => p.extra.shares != null && p.extra.shares > 0).sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  const latestShares = withShares.at(-1) ?? null;
  const sharesNow = latestShares ? latestShares.extra.shares! / perShareBasisFactor(latestShares.periodEnd, today, input.actions) : null;
  // The engine reads "shares two years back" on the share basis of that date (see ownershipMetrics).
  const back = (months: number): number | null => {
    if (!latestShares) return null;
    const target = monthIndex(latestShares.periodEnd) - months;
    const p = withShares.filter((x) => Math.abs(monthIndex(x.periodEnd) - target) <= 1).at(-1);
    if (!p) return null;
    const then = addMonths(today, -months);
    return p.extra.shares! / perShareBasisFactor(p.periodEnd, then, input.actions);
  };
  let oneBack = back(12);
  let twoBack = back(24);
  // A share count that doubles (or halves) with no bonus issue or split on record is more likely a missing
  // corporate action than new shares: the dilution check would wrongly flag it, so the old counts are left out.
  if (sharesNow != null && twoBack != null) {
    const f = perShareBasisFactor(addMonths(today, -24), today, input.actions);
    const ratio = sharesNow / (twoBack / f);
    if (ratio >= 1.9 || ratio <= 1 / 1.9) {
      notes.push(`share count changed ${ratio.toFixed(2)}× in two years with no bonus or split on record: earlier counts left out`);
      oneBack = null;
      twoBack = null;
    }
  }

  // ---- shareholding and pledges ----
  const holdings = [...input.shareholding].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)).slice(-BUNDLE_HOLDING_QUARTERS);
  const pledges = [...input.pledges].sort((a, b) => a.asOf.localeCompare(b.asOf));
  const pledgeNow = pledges.at(-1) ?? null;
  const pledgeAt = (months: number) => {
    if (!pledgeNow) return null;
    const target = monthIndex(pledgeNow.asOf) - months;
    return pledges.find((p) => monthIndex(p.asOf) === target)?.promoterPledgedPct ?? null;
  };
  const shareholding: ShareholdingPattern | null = holdings.length || pledgeNow
    ? {
        symbol: input.symbol,
        quarters: holdings.map((h): ShareholdingQuarter => ({
          label: quarterLabel(h.periodEnd), periodEnd: h.periodEnd, promoterPct: h.promoterPct, fiiPct: h.fiiPct, diiPct: h.diiPct,
          governmentPct: h.governmentPct, publicPct: h.publicPct, shareholders: h.shareholders,
        })),
        pledge: { nowPct: pledgeNow?.promoterPledgedPct ?? null, quarterAgoPct: pledgeAt(3), yearAgoPct: pledgeAt(12) },
        provenance: provenance("shareholding patterns and promoter pledges"),
      }
    : null;

  // ---- banks' asset quality (standalone results) ----
  let assetQuality: FundamentalsBundle["assetQuality"] = null;
  if (layout === "BANK" || layout === "NBFC") {
    const lenderRows = (b: StatementBasis) => latestByEnd(input.periods.filter((p) => p.basis === b && p.kind === "Q" && p.extra.lender));
    const rows = lenderRows("STANDALONE").length ? lenderRows("STANDALONE") : lenderRows("CONSOLIDATED");
    const qs = rows.slice(-BUNDLE_QUARTERS).map((p): AssetQualityQuarter => ({
      label: quarterLabel(p.periodEnd), periodEnd: p.periodEnd, nimPct: null, gnpaPct: p.extra.lender!.gnpaPct, nnpaPct: p.extra.lender!.nnpaPct,
      casaPct: null, carPct: p.extra.lender!.carPct,
    }));
    if (qs.length) assetQuality = { symbol: input.symbol, basis: rows.at(-1)!.basis, quarters: qs, provenance: provenance("results and integrated filings (XBRL), lender ratios") };
  }

  // ---- snapshot ----
  const lastFiled = mine.map((p) => p.filedAt).filter((x): x is string => !!x).sort().at(-1) ?? null;
  const snapshot: CompanySnapshot | null = annual || quarterly
    ? {
        symbol: input.symbol, companyName: input.companyName, sector: input.sector, industry: input.industry,
        sharesOutstanding: sharesNow == null ? null : Math.round(sharesNow), sharesOneYearBack: oneBack == null ? null : Math.round(oneBack),
        sharesTwoYearsBack: twoBack == null ? null : Math.round(twoBack), marketCapCr: null, closePrice: null,
        // The engine falls back to the dividends paid in the latest fiscal year's cash-flow statement.
        dividendCr: null, pledgedPct: pledgeNow?.promoterPledgedPct ?? null,
        lastResultDate: lastFiled ? istDate(new Date(lastFiled)) : null, nextResultDate: null,
        peMedian3y: null, peMedian5y: null, peMedian10y: null, industryPeMedian: null,
        metrics: latestShares ? { "Share count from": latestShares.periodEnd } : {},
        provenance: provenance("results and integrated filings (XBRL), share capital"),
      }
    : null;

  const latestPeriod = [annualPeriods.at(-1)?.periodEnd, quarterPeriods.at(-1)?.periodEnd].filter((x): x is string => !!x).sort().at(-1) ?? null;
  return {
    bundle: { symbol: input.symbol, annual, quarterly, snapshot, shareholding, assetQuality, peers: null },
    basis, layout, latestPeriod, notes,
  };
}

/** One record per period end (the last one wins: records come in filing order), oldest first. */
function latestByEnd<T extends { periodEnd: IsoDate }>(rows: readonly T[]): T[] {
  const m = new Map<IsoDate, T>();
  for (const r of rows) m.set(r.periodEnd, r);
  return [...m.values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}

/** Last (or `day`) day of the month with this month index (year × 12 + month − 1). */
function lastDayOfMonth(index: number, day?: number): IsoDate {
  const y = Math.floor(index / 12);
  const m = index - y * 12;
  const d = day ?? new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// ------------------------------------------------------------------ storage

/** A month-end close as traded (not adjusted), for the stock's own P/E history. */
export interface MonthEndClose {
  date: IsoDate;
  close: number;
}

export interface BundlePayload {
  v: 1;
  bundle: FundamentalsBundle;
  /** Unadjusted month-end closes up to assembly: the reader adjusts them for splits and bonus issues. */
  monthEnds: MonthEndClose[];
}

/** gzip-compressed JSON in base64: about a quarter of the JSON's size, and plain text in the database. */
export function encodeBundlePayload(bundle: FundamentalsBundle, monthEnds: readonly MonthEndClose[]): string {
  const payload: BundlePayload = { v: 1, bundle, monthEnds: [...monthEnds] };
  return gzipSync(Buffer.from(JSON.stringify(payload)), { level: 9 }).toString("base64");
}

export function decodeBundlePayload(text: string): BundlePayload {
  const payload = JSON.parse(gunzipSync(Buffer.from(text, "base64")).toString("utf8")) as BundlePayload;
  if (payload?.v !== 1 || !payload.bundle) throw new Error("not a fundamentals bundle payload (version 1)");
  return payload;
}
