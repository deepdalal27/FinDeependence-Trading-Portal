/**
 * Financial results as companies file them in XBRL with NSE: the "old" results format (in-bse-fin taxonomy, up to
 * the quarter to December 2024) and SEBI's integrated filing (in-capmkt taxonomy, from the quarter to March 2025).
 * Both use the same element names, so one mapping reads both.
 *
 * What a filing holds (seen in real filings, December 2026):
 *  - The quarter's profit and loss (context "OneD") and the year to date ("FourD"; the whole fiscal year in the
 *    fourth-quarter filing). Context dates can be wrong in the file (a fourth-quarter filing gave its year-to-date
 *    context the quarter's dates), so the period is read from the facts DateOfStartOfReportingPeriod and
 *    DateOfEndOfReportingPeriod of each context, and from the context only when those facts are missing.
 *  - The balance sheet ("OneI") and the year-to-date cash flow in the half-year and fourth-quarter filings.
 *  - Amounts in rupees (whatever the "level of rounding"): divided by 10^7 here, for ₹ crore.
 *  - Separate formats for banks (Indian GAAP lines: interest earned, operating expenses, provisions, deposits,
 *    advances) and NBFCs (Ind AS lines for lenders). The file name says which (BANKING_, NBFC_).
 *
 * Mapping to the provider-independent statement lines (@fd/core STATEMENT_FIELDS), with the conventions the
 * fundamental engine already uses for StockScans:
 *  - expenses = total expenses − finance costs − depreciation (operating expenses); operating profit = revenue −
 *    expenses (EBITDA before other income).
 *  - other income includes exceptional items, which are also given on their own line.
 *  - PAT is the profit attributable to the owners of the parent where the filing gives it (consolidated results;
 *    the profit behind EPS and the equity it is compared with), else the period's profit; the total including
 *    non-controlling interests is kept as `patTotal`. EPS is basic EPS as filed (not restated for later bonus
 *    issues or splits: the assembler restates it).
 *  - cash-flow outflows are negative (purchases of fixed assets, dividends and interest paid, tax paid).
 *  - a line the filing does not contain stays null; filers fill inapplicable lines with 0, kept as 0.
 */
import type { CompanyLayout, IsoDate, StatementBasis, StatementField } from "@fd/core";
import { factNumber, parseXbrl, type XbrlContext, type XbrlInstance } from "./xbrl.js";

export type StatementLines = Partial<Record<StatementField, number>>;

export interface FiledPeriod {
  start: IsoDate;
  end: IsoDate;
  /** Whole months covered (3, 6, 9 or 12 for normal filings). */
  months: number;
  /** `pat` is the profit attributable to the owners of the parent when the filing gives it (the profit behind EPS). */
  values: StatementLines;
  /** Profit for the period including non-controlling interests, ₹ crore. */
  patTotal: number | null;
  /** Profit attributable to owners of the parent, ₹ crore, when filed (consolidated results). */
  patOwners: number | null;
}

/** Banks' ratios in percent (standalone results). Total capital adequacy is rarely filed: Tier 2 is not in the format. */
export interface LenderRatios {
  gnpaPct: number | null;
  nnpaPct: number | null;
  cet1Pct: number | null;
  /** CET1 plus additional Tier 1. */
  tier1Pct: number | null;
  carPct: number | null;
}

export interface FilingIssue {
  code: string;
  severity: "INFO" | "WARNING" | "ERROR";
  message: string;
}

export interface ParsedResult {
  symbol: string | null;
  companyName: string | null;
  isin: string | null;
  layout: CompanyLayout;
  basis: StatementBasis | null;
  audited: boolean | null;
  fiscalYearStart: IsoDate | null;
  fiscalYearEnd: IsoDate | null;
  /** The reporting period itself: normally the quarter. */
  current: FiledPeriod | null;
  /** From the start of the fiscal year to the end of the reporting period, with the cash flow when filed. */
  yearToDate: FiledPeriod | null;
  /** Closing balances at the end of the reporting period, when the filing has a balance sheet. */
  balanceSheet: { date: IsoDate; values: StatementLines } | null;
  lender: LenderRatios | null;
  /** Profit attributable to owners of the parent, ₹ crore (current period), when filed. */
  patOwners: number | null;
  faceValue: number | null;
  /** Paid-up equity capital ÷ face value: the share count at the end of the period. */
  shares: number | null;
  issues: FilingIssue[];
}

export class UnsupportedFilingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedFilingError";
  }
}

const CRORE = 1e7;

/** The company layout a filing uses, from its file name (BANKING_, NBFC_, INSURANCE) or, failing that, its lines. */
export function layoutOf(url: string, inst?: XbrlInstance): CompanyLayout {
  const file = url.slice(url.lastIndexOf("/") + 1).toUpperCase();
  if (file.includes("BANKING")) return "BANK";
  if (file.includes("NBFC")) return "NBFC";
  if (file.includes("INSURANCE") || file.includes("INSURER")) return "INSURER";
  if (inst) {
    const names = new Set(inst.facts.map((f) => f.name));
    if (names.has("InterestExpended") && names.has("Advances")) return "BANK";
    if (names.has("ImpairmentOnFinancialInstruments") && names.has("Loans")) return "NBFC";
  }
  return "INDUSTRIAL";
}

const monthsBetween = (start: IsoDate, end: IsoDate) => {
  const s = Number(start.slice(0, 4)) * 12 + Number(start.slice(5, 7));
  const e = Number(end.slice(0, 4)) * 12 + Number(end.slice(5, 7));
  return e - s + 1;
};

/** The first day of the three months that end with `end`'s month. */
const quarterStart = (end: IsoDate): IsoDate => {
  const m = Number(end.slice(0, 4)) * 12 + Number(end.slice(5, 7)) - 3;
  return `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01`;
};

const isoOf = (s: string | undefined | null): IsoDate | null => {
  const t = (s ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
};

interface Ctx {
  ctx: XbrlContext;
  /** False for a main context that the file names in its facts but does not write (see MAIN_CONTEXT). */
  written: boolean;
  nums: Map<string, number>;
  texts: Map<string, string>;
}

/**
 * The main contexts, as the exchange's filing utility names them: "One" is the reporting period (the quarter),
 * "Four" the year to date; "D" a duration, "I" the balance date. NSE's results files of 2018 to 2023 often use
 * these in their facts without writing the contexts themselves (only the dimension contexts are written): most
 * fourth-quarter files, and banks' files. Such a context is read as one without dimensions, dated from the filing
 * (readResults).
 */
const MAIN_CONTEXT = /^(One|Four)[DI]$/;

function byContext(inst: XbrlInstance): Map<string, Ctx> {
  const out = new Map<string, Ctx>();
  for (const f of inst.facts) {
    let c = out.get(f.contextRef);
    if (!c) {
      const written = inst.contexts.get(f.contextRef);
      const ctx: XbrlContext | null = written ?? (MAIN_CONTEXT.test(f.contextRef) ? { id: f.contextRef, start: null, end: null, instant: null, dims: {} } : null);
      if (!ctx || Object.keys(ctx.dims).length) continue;
      out.set(f.contextRef, (c = { ctx, written: written != null, nums: new Map(), texts: new Map() }));
    }
    // Some filers leave unitRef off numeric facts (a bank's total assets): numbers are read by their text.
    const x = factNumber(f);
    if (x != null && !c.nums.has(f.name)) c.nums.set(f.name, x);
    if (!f.nil && f.value && !c.texts.has(f.name)) c.texts.set(f.name, f.value);
  }
  return out;
}

/** The period a duration context reports: its own DateOf…ReportingPeriod facts first, the context dates second. */
function periodOf(c: Ctx): { start: IsoDate; end: IsoDate } | null {
  const start = isoOf(c.texts.get("DateOfStartOfReportingPeriod")) ?? c.ctx.start;
  const end = isoOf(c.texts.get("DateOfEndOfReportingPeriod")) ?? c.ctx.end;
  return start && end && start <= end ? { start, end } : null;
}

/** Reads numbers from one context. `amt` returns ₹ crore; `sum` adds the lines present (null when none is). */
function reader(c: Ctx | undefined) {
  const raw = (...names: string[]) => {
    for (const n of names) {
      const x = c?.nums.get(n);
      if (x != null) return x;
    }
    return null;
  };
  const amt = (...names: string[]) => {
    const x = raw(...names);
    return x == null ? null : x / CRORE;
  };
  const sum = (...names: string[]) => {
    let s = 0;
    let any = false;
    for (const n of names) {
      const x = c?.nums.get(n);
      if (x != null) {
        s += x;
        any = true;
      }
    }
    return any ? s / CRORE : null;
  };
  return { raw, amt, sum };
}

const sub = (a: number | null, ...b: Array<number | null>) => (a == null || b.some((x) => x == null) ? null : b.reduce<number>((s, x) => s - x!, a));
const add = (a: number | null, b: number | null) => (a == null ? null : a + (b ?? 0));
const neg = (x: number | null) => (x == null ? null : -Math.abs(x));

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

function put(out: StatementLines, field: StatementField, x: number | null) {
  if (x != null && Number.isFinite(x)) out[field] = round4(x);
}

/** Profit attributable to the owners of the parent (consolidated results), ₹ crore; null when not filed. */
function ownersProfit(c: Ctx | undefined): number | null {
  return reader(c).amt("ProfitOrLossAttributableToOwnersOfParent", "ProfitLossAfterTaxesMinorityInterestAndShareOfProfitLossOfAssociates");
}

function profitAndLoss(layout: CompanyLayout, c: Ctx | undefined): StatementLines {
  const { raw, amt, sum } = reader(c);
  const out: StatementLines = {};
  if (layout === "BANK") {
    const revenue = amt("InterestEarned");
    const interestExpended = amt("InterestExpended");
    const opex = amt("OperatingExpenses");
    const provisions = amt("ProvisionsOtherThanTaxAndContingencies");
    const expenses = opex == null ? null : opex + (provisions ?? 0);
    const exceptional = sum("ExceptionalItems", "ExtraordinaryItems");
    put(out, "revenue", revenue);
    put(out, "interestExpended", interestExpended);
    put(out, "expenses", expenses);
    put(out, "employeeCost", amt("EmployeesCost", "EmployeeBenefitExpense"));
    put(out, "financingProfit", sub(revenue, interestExpended, expenses));
    put(out, "otherIncome", add(amt("OtherIncome"), exceptional));
    put(out, "exceptionalItems", exceptional);
    put(out, "pbt", amt("ProfitLossFromOrdinaryActivitiesBeforeTax", "ProfitBeforeTax"));
    put(out, "tax", amt("TaxExpense"));
    put(out, "pat", amt("ProfitLossForThePeriod", "ProfitLossFromOrdinaryActivitiesAfterTax", "ProfitLossForPeriod"));
    put(out, "eps", raw("BasicEarningsPerShareAfterExtraordinaryItems", "BasicEarningsPerShareBeforeExtraordinaryItems", "BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations"));
    return out;
  }
  const revenue = amt("RevenueFromOperations");
  const total = amt("Expenses");
  const finance = amt("FinanceCosts");
  const dep = amt("DepreciationDepletionAndAmortisationExpense");
  const expenses = sub(total, finance, dep);
  const exceptional = amt("ExceptionalItemsBeforeTax", "ExceptionalItems");
  put(out, "revenue", revenue);
  put(out, "expenses", expenses);
  put(out, "employeeCost", amt("EmployeeBenefitExpense"));
  put(out, "depreciation", dep);
  put(out, "otherIncome", add(amt("OtherIncome"), exceptional));
  put(out, "exceptionalItems", exceptional);
  put(out, "pbt", amt("ProfitBeforeTax", "ProfitLossBeforeTax"));
  put(out, "tax", amt("TaxExpense"));
  put(out, "pat", amt("ProfitLossForPeriod", "ProfitLossForThePeriod"));
  put(out, "eps", raw("BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations", "BasicEarningsLossPerShareFromContinuingOperations"));
  if (layout === "NBFC") {
    put(out, "interestExpended", finance);
    put(out, "financingProfit", sub(revenue, finance, expenses));
  } else {
    put(out, "interest", finance);
    put(out, "operatingProfit", sub(revenue, expenses));
    const material = c?.nums.has("CostOfMaterialsConsumed") || c?.nums.has("PurchasesOfStockInTrade")
      ? sum("CostOfMaterialsConsumed", "PurchasesOfStockInTrade", "ChangesInInventoriesOfFinishedGoodsWorkInProgressAndStockInTrade")
      : null;
    put(out, "materialCost", material);
  }
  return out;
}

function balanceSheet(layout: CompanyLayout, c: Ctx | undefined): StatementLines {
  const { amt, sum } = reader(c);
  const out: StatementLines = {};
  if (layout === "BANK") {
    put(out, "equityCapital", amt("Capital", "EquityShareCapital"));
    put(out, "reserves", amt("ReservesAndSurplus", "OtherEquity"));
    put(out, "deposits", amt("Deposits"));
    put(out, "totalBorrowings", amt("Borrowings"));
    put(out, "otherLiabilities", amt("OtherLiabilitiesAndProvisions"));
    put(out, "totalLiabilities", amt("CapitalAndLiabilities", "EquityAndLiabilities"));
    put(out, "cash", sum("CashAndBalancesWithReserveBankOfIndia", "BalancesWithBanksAndMoneyAtCallAndShortNotice"));
    put(out, "investments", amt("Investments"));
    put(out, "advances", amt("Advances"));
    put(out, "fixedAssets", amt("FixedAssets"));
    put(out, "otherAssets", amt("OtherAssets"));
    put(out, "totalAssets", amt("Assets"));
    return out;
  }
  put(out, "equityCapital", amt("EquityShareCapital"));
  put(out, "reserves", amt("OtherEquity"));
  put(out, "totalLiabilities", amt("EquityAndLiabilities"));
  put(out, "totalAssets", amt("Assets"));
  put(out, "cash", sum("CashAndCashEquivalents", "BankBalanceOtherThanCashAndCashEquivalents"));
  put(out, "ppe", amt("PropertyPlantAndEquipment"));
  put(out, "cwip", amt("CapitalWorkInProgress"));
  put(out, "fixedAssets", sum("PropertyPlantAndEquipment", "CapitalWorkInProgress", "InvestmentProperty", "Goodwill", "OtherIntangibleAssets", "IntangibleAssetsUnderDevelopment"));
  if (layout === "NBFC") {
    const leases = sum("LeaseLiabilities");
    put(out, "deposits", amt("Deposits"));
    put(out, "totalBorrowings", add(sum("DebtSecurities", "Borrowings", "BorrowingsOtherThanDebtSecurities", "SubordinatedLiabilities"), leases));
    put(out, "leaseLiabilities", leases);
    put(out, "advances", amt("Loans"));
    put(out, "investments", amt("Investments"));
    put(out, "receivables", sum("TradeReceivables", "OtherReceivables"));
    return out;
  }
  const leases = sum("LeaseLiabilitiesNoncurrent", "LeaseLiabilitiesCurrent", "LeaseLiabilities");
  const longTerm = amt("BorrowingsNoncurrent");
  const shortTerm = amt("BorrowingsCurrent");
  put(out, "longTermBorrowings", longTerm);
  put(out, "shortTermBorrowings", shortTerm);
  put(out, "leaseLiabilities", leases);
  put(out, "totalBorrowings", longTerm == null && shortTerm == null ? null : (longTerm ?? 0) + (shortTerm ?? 0) + (leases ?? 0));
  put(out, "currentLiabilities", amt("CurrentLiabilities"));
  put(out, "nonCurrentLiabilities", amt("NoncurrentLiabilities"));
  put(out, "tradePayables", sum("TradePayablesCurrent", "TradePayablesNoncurrent"));
  put(out, "currentAssets", amt("CurrentAssets"));
  put(out, "nonCurrentAssets", amt("NoncurrentAssets"));
  put(out, "inventories", amt("Inventories"));
  put(out, "receivables", amt("TradeReceivablesCurrent"));
  put(out, "investments", sum("NoncurrentInvestments", "CurrentInvestments", "InvestmentsAccountedForUsingEquityMethod"));
  return out;
}

function cashFlow(c: Ctx | undefined): StatementLines {
  const { amt, sum } = reader(c);
  const out: StatementLines = {};
  const cfo = amt("CashFlowsFromUsedInOperatingActivities", "CashFlowsFromUsedInOperatingActivitiesBeforeExtraordinaryItems");
  if (cfo == null) return out;
  put(out, "cfo", cfo);
  const tax = amt("IncomeTaxesPaidRefundClassifiedAsOperatingActivities");
  put(out, "taxPaid", tax == null ? null : -tax);
  put(out, "cfi", amt("CashFlowsFromUsedInInvestingActivities", "CashFlowsFromUsedInInvestingActivitiesBeforeExtraordinaryItems"));
  put(out, "fixedAssetsPurchased", neg(sum(
    "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities", "PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities",
    "PurchaseOfInvestmentPropertyClassifiedAsInvestingActivities", "PurchaseOfIntangibleAssetsUnderDevelopment",
  )));
  put(out, "fixedAssetsSold", sum(
    "ProceedsFromSalesOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities", "ProceedsFromSalesOfIntangibleAssetsClassifiedAsInvestingActivities",
    "ProceedsFromSalesOfInvestmentPropertyClassifiedAsInvestingActivities", "ProceedsFromSalesOfIntangibleAssetsUnderDevelopment",
  ));
  put(out, "interestReceived", sum("InterestReceivedClassifiedAsInvestingActivities", "InterestReceivedClassifiedAsOperatingActivities"));
  put(out, "dividendsReceived", sum("DividendsReceivedClassifiedAsInvestingActivities", "DividendsReceivedClassifiedAsOperatingActivities"));
  put(out, "cff", amt("CashFlowsFromUsedInFinancingActivities", "CashFlowsFromUsedInFinancingActivitiesBeforeExtraordinaryItems"));
  put(out, "interestPaid", neg(sum("InterestPaidClassifiedAsFinancingActivities", "InterestPaidClassifiedAsOperatingActivities")));
  put(out, "dividendsPaid", neg(sum("DividendsPaidClassifiedAsFinancingActivities", "DividendsPaidClassifiedAsOperatingActivities")));
  put(out, "netCashFlow", amt("IncreaseDecreaseInCashAndCashEquivalents", "IncreaseDecreaseInCashAndCashEquivalentsBeforeEffectOfExchangeRateChanges"));
  return out;
}

/**
 * Banks' asset-quality and capital ratios, from their standalone results, in percent. Filers give them as fractions
 * (0.0111 for 1.11%, checked on HDFC Bank, SBI and Yes Bank filings, December 2026); consolidated results fill them
 * with 0, so zero means not given. Some filings have the scale wrong (Yes Bank's results to March 2024 gave CET1 as
 * 0.0012 for about 12%), so a filing's ratios are kept only when its CET1 is a plausible bank capital ratio
 * (4–60%) or, without CET1, its gross NPA is at least 0.05%, and net NPA does not exceed gross NPA.
 */
function lenderRatios(c: Ctx | undefined, issues: FilingIssue[]): LenderRatios | null {
  if (!c) return null;
  const pct = (...names: string[]) => {
    for (const n of names) {
      const x = c.nums.get(n);
      if (x != null && x !== 0) return round4(x * 100);
    }
    return null;
  };
  const cet1 = pct("CET1Ratio");
  const at1 = pct("AdditionalTier1Ratio");
  const gnpa = pct("PercentageOfGrossNpa", "PercentageOfGrossNPA");
  const nnpa = pct("PercentageOfNpa", "PercentageOfNetNpa", "PercentageOfNetNPA");
  const car = pct("CapitalAdequacyRatio", "CapitalAdequacyRatioBaselIII");
  if (cet1 == null && gnpa == null && nnpa == null && car == null) return null;
  const plausible = cet1 != null ? cet1 >= 4 && cet1 <= 60 : gnpa != null && gnpa >= 0.05 && gnpa <= 60;
  if (!plausible || (gnpa != null && nnpa != null && nnpa > gnpa + 1e-9)) {
    issues.push({
      code: "LENDER_RATIO_SCALE", severity: "WARNING",
      message: `lender ratios left out: implausible as filed (CET1 ${cet1 ?? "n/a"}%, gross NPA ${gnpa ?? "n/a"}%, net NPA ${nnpa ?? "n/a"}%)`,
    });
    return null;
  }
  return { gnpaPct: gnpa, nnpaPct: nnpa, cet1Pct: cet1, tier1Pct: cet1 != null ? round4(cet1 + (at1 ?? 0)) : null, carPct: car };
}

/** Share counts outside this range are not a listed company's (the most on NSE, Vodafone Idea's, are about 10^11). */
const MIN_SHARES = 1e4;
const MAX_SHARES = 5e11;
/** Face values are round amounts (₹1, ₹2.50, ₹10, ₹100): two significant digits at most. */
const roundAmount = (x: number) => Math.abs(Number(x.toPrecision(2)) - x) <= 1e-9 * Math.max(1, Math.abs(x));

const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

/** Reads one results filing (old format or integrated). `url` names the file, for the layout. */
export function readResultsFiling(xml: string, url: string): ParsedResult {
  const inst = parseXbrl(xml);
  return readResults(inst, url);
}

export function readResults(inst: XbrlInstance, url: string): ParsedResult {
  const layout = layoutOf(url, inst);
  const contexts = byContext(inst);
  const issues: FilingIssue[] = [];
  const text = (name: string) => {
    for (const c of contexts.values()) {
      const t = c.texts.get(name);
      if (t) return t;
    }
    return null;
  };
  const fyStart = isoOf(text("DateOfStartOfFinancialYear"));
  const fyEnd = isoOf(text("DateOfEndOfFinancialYear"));
  const nature = (text("NatureOfReportStandaloneConsolidated") ?? "").toLowerCase();
  const basis: StatementBasis | null = nature.startsWith("consolidated") ? "CONSOLIDATED" : nature.startsWith("standalone") ? "STANDALONE" : null;
  const audited = (() => {
    const a = (text("WhetherResultsAreAuditedOrUnaudited") ?? "").toLowerCase();
    return a.startsWith("audited") ? true : a.startsWith("unaudited") || a.startsWith("un-audited") ? false : null;
  })();

  // Main contexts the file does not write take the filing's dates: they end on its reporting date, the year to
  // date starts with the fiscal year and the reporting period with its quarter. A context's own date facts still
  // come first (periodOf).
  const filingEnd = isoOf(text("DateOfEndOfReportingPeriod"));
  for (const [id, c] of contexts) {
    if (c.written || !filingEnd) continue;
    if (id.endsWith("I")) c.ctx.instant = filingEnd;
    else Object.assign(c.ctx, { start: id.startsWith("Four") ? fyStart : quarterStart(filingEnd), end: filingEnd });
  }

  // Duration contexts with figures: the reporting period is the one ending last with the shortest span (the
  // quarter); the year to date ends there too and starts at the fiscal year's start.
  const durations = [...contexts.entries()]
    .map(([id, c]) => ({ id, c, p: c.ctx.instant ? null : periodOf(c) }))
    .filter((x): x is { id: string; c: Ctx; p: { start: IsoDate; end: IsoDate } } => x.p != null && x.c.nums.size > 0);
  if (!durations.length) throw new UnsupportedFilingError("no reporting-period context with figures");
  const reportEnd = filingEnd ?? durations.map((d) => d.p.end).sort().at(-1)!;
  const atEnd = durations.filter((d) => d.p.end === reportEnd);
  if (!atEnd.length) throw new UnsupportedFilingError(`no context ends on the reporting date ${reportEnd}`);
  const span = (d: (typeof atEnd)[number]) => monthsBetween(d.p.start, d.p.end);
  const named = (id: string) => atEnd.find((d) => d.id === id);
  const shortest = [...atEnd].sort((a, b) => span(a) - span(b))[0]!;
  const longest = [...atEnd].sort((a, b) => span(b) - span(a))[0]!;
  const cur = named("OneD") ?? shortest;
  const ytd = named("FourD") ?? (fyStart ? atEnd.find((d) => d.p.start === fyStart) : undefined) ?? longest;

  const period = (d: typeof cur, withCashFlow: boolean): FiledPeriod => {
    const values = profitAndLoss(layout, d.c);
    if (withCashFlow) Object.assign(values, cashFlow(d.c));
    const patTotal = values.pat ?? null;
    const patOwners = ownersProfit(d.c);
    if (patOwners != null) put(values, "pat", patOwners);
    return { start: d.p.start, end: d.p.end, months: monthsBetween(d.p.start, d.p.end), values, patTotal, patOwners: patOwners == null ? null : round4(patOwners) };
  };
  const current = period(cur, cur === ytd);
  const yearToDate = cur === ytd ? current : period(ytd, true);

  const instants = [...contexts.entries()].filter(([, c]) => c.ctx.instant === reportEnd && c.nums.size > 0);
  const bsCtx = (instants.find(([id]) => id === "OneI") ?? instants.sort((a, b) => b[1].nums.size - a[1].nums.size)[0])?.[1];
  const bsValues = bsCtx ? balanceSheet(layout, bsCtx) : {};
  const balance = bsValues.totalAssets != null ? { date: reportEnd, values: bsValues } : null;

  const r = reader(cur.c);
  const faceValue = r.raw("FaceValueOfEquityShareCapital");
  const paidUp = r.raw("PaidUpValueOfEquityShareCapital");
  let shares = faceValue && paidUp && faceValue > 0 ? Math.round(paidUp / faceValue) : null;

  // ---- checks ----
  const v = current.values;
  if (v.revenue == null) issues.push({ code: "NO_REVENUE", severity: "WARNING", message: "the filing has no revenue line" });
  const pbt = v.pbt;
  if (layout === "INDUSTRIAL" && v.operatingProfit != null && v.otherIncome != null && v.interest != null && v.depreciation != null && pbt != null) {
    const implied = v.operatingProfit + v.otherIncome - v.interest - v.depreciation;
    if (!close(implied, pbt, 0.01)) issues.push({ code: "PNL_IDENTITY", severity: "WARNING", message: `operating profit + other income − interest − depreciation = ${implied.toFixed(2)} Cr, PBT ${pbt.toFixed(2)} Cr` });
  }
  if (balance && balance.values.totalLiabilities != null && !close(balance.values.totalAssets!, balance.values.totalLiabilities, 0.005)) {
    issues.push({ code: "BALANCE_SHEET_IDENTITY", severity: "WARNING", message: `total assets ${balance.values.totalAssets} Cr ≠ equity and liabilities ${balance.values.totalLiabilities} Cr` });
  }
  // The share count (paid-up capital ÷ face value) against profit ÷ EPS. Filers get the capital lines wrong (seen:
  // the capital in crore typed as the face value, a paid-up value off by a stray scale), and EPS can differ from
  // profit ÷ shares (distributions on perpetual securities make it negative on a profit), so a count the filing
  // contradicts is left out and its figures are kept. Amounts in another unit (lakhs or crores typed as rupees)
  // leave profit ÷ EPS two orders of magnitude or more from a sound count: the filing is rejected.
  if (shares != null && !(shares >= MIN_SHARES && shares <= MAX_SHARES && roundAmount(faceValue!))) {
    issues.push({ code: "SHARE_COUNT_UNCLEAR", severity: "WARNING", message: `paid-up capital ${paidUp} ÷ face value ${faceValue} gives ${shares} shares: share count left out` });
    shares = null;
  }
  const profit = v.pat ?? null;
  if (profit != null && v.eps != null && shares != null && profit !== 0 && v.eps !== 0 && Math.sign(profit) === Math.sign(v.eps)) {
    const impliedShares = (profit * CRORE) / v.eps;
    const ratio = impliedShares / shares;
    if (ratio <= 1 / 50 || ratio >= 50) {
      issues.push({ code: "UNIT_MISMATCH", severity: "ERROR", message: `profit ÷ EPS implies ${Math.round(impliedShares)} shares against ${shares} paid up: amounts are not in rupees` });
    } else if (!(ratio > 0.5 && ratio < 2)) {
      issues.push({ code: "SHARE_COUNT_UNCLEAR", severity: "WARNING", message: `profit ÷ EPS implies ${Math.round(impliedShares)} shares against ${shares} paid up: share count left out` });
      shares = null;
    }
  }
  return {
    symbol: text("Symbol"),
    companyName: text("NameOfTheCompany") ?? text("NameOfBank"),
    isin: text("ISIN"),
    layout,
    basis,
    audited,
    fiscalYearStart: fyStart,
    fiscalYearEnd: fyEnd,
    current,
    yearToDate,
    balanceSheet: balance,
    lender: layout === "BANK" || layout === "NBFC" ? lenderRatios(cur.c, issues) : null,
    patOwners: current.patOwners,
    faceValue,
    shares,
    issues,
  };
}
