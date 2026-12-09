/**
 * Synthetic XBRL results filings for tests: made-up companies and numbers in the shape NSE's filings have (contexts
 * OneD = quarter, FourD = year to date, OneI = balance date; amounts in rupees). No real filing is committed.
 */

export interface FixtureContext {
  id: string;
  start?: string;
  end?: string;
  instant?: string;
  dims?: Record<string, string>;
}

export interface FixtureFact {
  name: string;
  ctx: string;
  value: string | number;
  unit?: string | null;
  decimals?: string | null;
  nil?: boolean;
}

const NAMESPACES: Record<string, string> = {
  "in-bse-fin": "http://www.bseindia.com/xbrl/fin/2020-03-31/in-bse-fin",
  "in-capmkt": "http://www.sebi.gov.in/xbrl/2025-01-31/in-capmkt",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** An XBRL instance document with these contexts and facts. */
export function xbrlInstance(contexts: readonly FixtureContext[], facts: readonly FixtureFact[], prefix: "in-bse-fin" | "in-capmkt" = "in-bse-fin"): string {
  const ctx = contexts.map((c) => {
    const period = c.instant ? `<xbrli:instant>${c.instant}</xbrli:instant>` : `<xbrli:startDate>${c.start}</xbrli:startDate><xbrli:endDate>${c.end}</xbrli:endDate>`;
    const dims = Object.entries(c.dims ?? {}).map(([d, m]) => `<xbrldi:explicitMember dimension="${prefix}:${d}">${prefix}:${m}</xbrldi:explicitMember>`).join("");
    const seg = dims ? `<xbrli:segment>${dims}</xbrli:segment>` : "";
    return `<xbrli:context id="${c.id}"><xbrli:entity><xbrli:identifier scheme="http://www.nseindia.com">TEST</xbrli:identifier>${seg}</xbrli:entity><xbrli:period>${period}</xbrli:period></xbrli:context>`;
  });
  const fs = facts.map((f) => {
    const attrs = [`contextRef="${f.ctx}"`, f.unit ? `unitRef="${f.unit}"` : "", f.decimals ? `decimals="${f.decimals}"` : "", f.nil ? `xsi:nil="true"` : ""].filter(Boolean).join(" ");
    return f.nil ? `<${prefix}:${f.name} ${attrs}/>` : `<${prefix}:${f.name} ${attrs}>${esc(String(f.value))}</${prefix}:${f.name}>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- synthetic filing for tests -->
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:${prefix}="${NAMESPACES[prefix]}">
<xbrli:unit id="INR"><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unit>
<xbrli:unit id="pure"><xbrli:measure>xbrli:pure</xbrli:measure></xbrli:unit>
<xbrli:unit id="INRPerShare"><xbrli:divide><xbrli:unitNumerator><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unitNumerator><xbrli:unitDenominator><xbrli:measure>xbrli:shares</xbrli:measure></xbrli:unitDenominator></xbrli:divide></xbrli:unit>
${ctx.join("\n")}
${fs.join("\n")}
</xbrli:xbrl>`;
}

/** Lines of one context: element name → amount in ₹ crore (converted to rupees) or, for ratios and per-share figures, as given. */
export type Lines = Record<string, number>;

export interface FilingSpec {
  symbol: string;
  name?: string;
  basis?: "Consolidated" | "Standalone";
  prefix?: "in-bse-fin" | "in-capmkt";
  fyStart: string;
  fyEnd: string;
  /** The reporting period (quarter): context OneD. */
  quarter: [string, string];
  /** Year to date: context FourD (omit for a first quarter, where it equals the quarter). */
  ytd?: [string, string];
  /** ₹ crore, quarter. */
  pnl: Lines;
  /** ₹ crore, year to date (profit and loss, and cash flow). */
  ytdPnl?: Lines;
  /** ₹ crore at the period end (context OneI). */
  bs?: Lines;
  eps: number;
  ytdEps?: number;
  faceValue: number;
  shares: number;
  audited?: boolean;
  /** Ratios given as filed (fractions), quarter context. */
  ratios?: Lines;
  /** The year-to-date context carries the quarter's dates (a filing error seen in real files); the facts are right. */
  wrongYtdContextDates?: boolean;
  /** Amounts are multiplied by this instead of 10^7 (a filer typing lakhs as rupees: 10^5). */
  rupeesPerCrore?: number;
  /**
   * The facts name the main contexts (OneD, FourD, OneI) but the file does not write them; only dimension contexts
   * are written, the year to date's with the quarter's dates (as in NSE's results files of 2018 to 2023).
   */
  unwrittenMainContexts?: boolean;
  /** No DateOfStartOfReportingPeriod facts (banks' files of 2023). */
  noPeriodStartFacts?: boolean;
  /** Paid-up capital in rupees as filed, when it is not shares × face value (filers' errors). */
  paidUpAsFiled?: number;
  extraFacts?: FixtureFact[];
}

const PER_SHARE = new Set(["BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations", "BasicEarningsPerShareAfterExtraordinaryItems"]);

/** A results filing (old format or integrated, by prefix) for the given figures. */
export function resultsFiling(o: FilingSpec): string {
  const crore = o.rupeesPerCrore ?? 1e7;
  const contexts: FixtureContext[] = [{ id: "OneD", start: o.quarter[0], end: o.quarter[1] }, { id: "OneI", instant: o.quarter[1] }];
  if (o.ytd) contexts.push(o.wrongYtdContextDates ? { id: "FourD", start: o.quarter[0], end: o.quarter[1] } : { id: "FourD", start: o.ytd[0], end: o.ytd[1] });
  const facts: FixtureFact[] = [];
  if (o.unwrittenMainContexts) {
    contexts.length = 0;
    for (const p of o.ytd ? ["One", "Four"] : ["One"]) {
      const id = `${p}OperatingExpenses01D`;
      contexts.push({ id, start: o.quarter[0], end: o.quarter[1], dims: { DetailsOfOtherExpensesAxis: `${p}OperatingExpenses01Member` } });
      facts.push({ name: "DescriptionOfOtherExpenses", ctx: id, value: "Freight" }, { name: "OtherExpenses", ctx: id, value: 123_400_000, unit: "INR", decimals: "-5" });
    }
  }
  const text = (name: string, value: string, ctx = "OneD") => facts.push({ name, ctx, value });
  text("Symbol", o.symbol);
  text("NameOfTheCompany", o.name ?? `${o.symbol} Limited`);
  text("NatureOfReportStandaloneConsolidated", o.basis ?? "Consolidated");
  text("WhetherResultsAreAuditedOrUnaudited", o.audited ? "Audited" : "Unaudited");
  text("DateOfStartOfFinancialYear", o.fyStart);
  text("DateOfEndOfFinancialYear", o.fyEnd);
  if (!o.noPeriodStartFacts) text("DateOfStartOfReportingPeriod", o.quarter[0]);
  text("DateOfEndOfReportingPeriod", o.quarter[1]);
  const amounts = (lines: Lines, ctx: string) => {
    for (const [name, v] of Object.entries(lines)) {
      facts.push(PER_SHARE.has(name) ? { name, ctx, value: v, unit: "INRPerShare", decimals: "2" } : { name, ctx, value: Math.round(v * crore), unit: "INR", decimals: "-5" });
    }
  };
  amounts(o.pnl, "OneD");
  facts.push({ name: o.prefix === "in-capmkt" ? "BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations" : "BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations", ctx: "OneD", value: o.eps, unit: "INRPerShare", decimals: "2" });
  facts.push({ name: "FaceValueOfEquityShareCapital", ctx: "OneD", value: o.faceValue, unit: "INRPerShare", decimals: "INF" });
  facts.push({ name: "PaidUpValueOfEquityShareCapital", ctx: "OneD", value: o.paidUpAsFiled ?? o.shares * o.faceValue, unit: "INR", decimals: "-5" });
  if (o.ytd) {
    if (!o.noPeriodStartFacts) text("DateOfStartOfReportingPeriod", o.ytd[0], "FourD");
    text("DateOfEndOfReportingPeriod", o.ytd[1], "FourD");
    amounts(o.ytdPnl ?? {}, "FourD");
    if (o.ytdEps != null) facts.push({ name: "BasicEarningsLossPerShareFromContinuingAndDiscontinuedOperations", ctx: "FourD", value: o.ytdEps, unit: "INRPerShare", decimals: "2" });
  }
  if (o.bs) amounts(o.bs, "OneI");
  for (const [name, v] of Object.entries(o.ratios ?? {})) facts.push({ name, ctx: "OneD", value: v, unit: "pure", decimals: "INF" });
  facts.push(...(o.extraFacts ?? []));
  return xbrlInstance(contexts, facts, o.prefix ?? "in-bse-fin");
}

/**
 * A manufacturer's quarter in ₹ crore that adds up: revenue, operating costs, depreciation, finance costs, other
 * income and tax, scaled by `size`. Gives the old-format element names (the integrated filing uses the same).
 */
export function industrialPnl(size: number): Lines {
  const revenue = 1000 * size;
  const materials = 600 * size;
  const employees = 80 * size;
  const other = 120 * size;
  const dep = 30 * size;
  const finance = 10 * size;
  const expenses = materials + employees + other + dep + finance;
  const otherIncome = 15 * size;
  const pbt = revenue + otherIncome - expenses;
  const tax = Math.round(pbt * 0.25 * 1e4) / 1e4;
  const pat = pbt - tax;
  return {
    RevenueFromOperations: revenue, OtherIncome: otherIncome, CostOfMaterialsConsumed: materials, EmployeeBenefitExpense: employees,
    OtherExpenses: other, DepreciationDepletionAndAmortisationExpense: dep, FinanceCosts: finance, Expenses: expenses,
    ProfitBeforeTax: pbt, TaxExpense: tax, ProfitLossForPeriod: pat, ProfitOrLossAttributableToOwnersOfParent: pat * 0.98,
    ProfitOrLossAttributableToNonControllingInterests: pat * 0.02,
  };
}

/** A balance sheet in ₹ crore that balances, scaled by `size`. */
export function industrialBalanceSheet(size: number): Lines {
  const ppe = 900 * size;
  const cwip = 100 * size;
  const inventories = 500 * size;
  const receivables = 400 * size;
  const cash = 200 * size;
  const investments = 300 * size;
  const assets = ppe + cwip + inventories + receivables + cash + investments;
  const capital = 50 * size;
  const ltBorrow = 150 * size;
  const stBorrow = 100 * size;
  const leases = 20 * size;
  const payables = 380 * size;
  const otherLiab = 200 * size;
  const equity = assets - (ltBorrow + stBorrow + leases + payables + otherLiab) - capital;
  return {
    PropertyPlantAndEquipment: ppe, CapitalWorkInProgress: cwip, Inventories: inventories, TradeReceivablesCurrent: receivables,
    CashAndCashEquivalents: cash, CurrentInvestments: investments, Assets: assets, EquityShareCapital: capital, OtherEquity: equity,
    BorrowingsNoncurrent: ltBorrow, BorrowingsCurrent: stBorrow, LeaseLiabilitiesNoncurrent: leases, TradePayablesCurrent: payables,
    OtherCurrentLiabilities: otherLiab, EquityAndLiabilities: assets,
    CurrentAssets: inventories + receivables + cash + investments, NoncurrentAssets: ppe + cwip,
  };
}

/** A year's cash flow in ₹ crore, outflows filed as positive numbers (as companies file them). */
export function industrialCashFlow(size: number): Lines {
  return {
    CashFlowsFromUsedInOperatingActivities: 420 * size, IncomeTaxesPaidRefundClassifiedAsOperatingActivities: 90 * size,
    CashFlowsFromUsedInInvestingActivities: -200 * size, PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities: 180 * size,
    ProceedsFromSalesOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities: 5 * size, CashFlowsFromUsedInFinancingActivities: -150 * size,
    DividendsPaidClassifiedAsFinancingActivities: 60 * size, InterestPaidClassifiedAsFinancingActivities: 40 * size,
    IncreaseDecreaseInCashAndCashEquivalents: 70 * size,
  };
}

/** Multiplies every line by `k` (a year from a quarter: k = 4). */
export const scaled = (lines: Lines, k: number): Lines => Object.fromEntries(Object.entries(lines).map(([n, v]) => [n, Math.round(v * k * 1e4) / 1e4]));

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A date as NSE's listings write it: "30-Sep-2026". */
export const nseDateText = (iso: string): string => `${iso.slice(8, 10)}-${MONTH_NAMES[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;

export interface SyntheticQuarterFiling {
  /** File name in NSE's XBRL folder. */
  name: string;
  xml: string;
  basis: "Consolidated" | "Standalone";
  fiscalQuarter: 1 | 2 | 3 | 4;
  quarter: [string, string];
  /** Integrated filing (from the fourth quarter of FY25, as at NSE) or the old results format. */
  integrated: boolean;
  audited: boolean;
  /** Broadcast date: 30 days after the quarter, 45 after the year end. */
  filedOn: string;
}

/**
 * The quarterly results filings of a made-up manufacturer with a March year end, from the first quarter of FY
 * `firstFy` to the quarter ending `lastQuarterEnd`. Each fiscal year is `growth` times the one before (10% by
 * default) from the industrial quarter times `scale`; second and fourth quarters carry the balance sheet and the
 * year-to-date cash flow.
 */
export function manufacturerFilings(o: {
  symbol: string; firstFy: number; lastQuarterEnd: string; shares: number; faceValue?: number; basis?: "Consolidated" | "Standalone"; scale?: number; growth?: number;
}): SyntheticQuarterFiling[] {
  const out: SyntheticQuarterFiling[] = [];
  const basis = o.basis ?? "Consolidated";
  for (let fy = o.firstFy; ; fy++) {
    const size = (o.growth ?? 1.1) ** (fy - o.firstFy) * (o.scale ?? 1);
    const fyStart = `${fy - 1}-04-01`;
    for (const q of [1, 2, 3, 4] as const) {
      const quarter: [string, string] = [
        [`${fy - 1}-04-01`, `${fy - 1}-06-30`], [`${fy - 1}-07-01`, `${fy - 1}-09-30`], [`${fy - 1}-10-01`, `${fy - 1}-12-31`], [`${fy}-01-01`, `${fy}-03-31`],
      ][q - 1] as [string, string];
      if (quarter[1] > o.lastQuarterEnd) return out;
      const pnl = industrialPnl(size);
      const eps = Math.round(((pnl.ProfitOrLossAttributableToOwnersOfParent! * 1e7) / o.shares) * 100) / 100;
      const integrated = quarter[1] >= "2025-03-31";
      const name = `${integrated ? "INTEGRATED_FILING_" : ""}INDAS_${o.symbol}_${basis[0]}_${quarter[1]}.xml`;
      const xml = resultsFiling({
        symbol: o.symbol, basis, prefix: integrated ? "in-capmkt" : "in-bse-fin", fyStart, fyEnd: `${fy}-03-31`, quarter, ytd: q === 1 ? undefined : [fyStart, quarter[1]], pnl,
        ytdPnl: q === 1 ? undefined : { ...scaled(pnl, q), ...(q % 2 === 0 ? scaled(industrialCashFlow(size), q / 4) : {}) },
        bs: q % 2 === 0 ? industrialBalanceSheet(size) : undefined, eps, ytdEps: Math.round(eps * q * 100) / 100, faceValue: o.faceValue ?? 10, shares: o.shares, audited: q === 4,
      });
      const filedOn = new Date(Date.parse(`${quarter[1]}T00:00:00Z`) + (q === 4 ? 45 : 30) * 86_400_000).toISOString().slice(0, 10);
      out.push({ name, xml, basis, fiscalQuarter: q, quarter, integrated, audited: q === 4, filedOn });
    }
  }
}
