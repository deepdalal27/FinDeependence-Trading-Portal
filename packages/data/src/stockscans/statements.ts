/**
 * Parser for StockScans `getFinancialStatements`: line items as rows, periods as columns, ₹ crore.
 *
 * Source quirks handled here (found in the recorded responses, see __fixtures__/stockscans):
 *  - Missing values usually print as "—", but some print as 0: HDFC Bank's TTM depreciation is 0 while FY26 is
 *    ₹4,195 Cr. A 0 in a TTM column where the latest fiscal year is non-zero, and a 0 in a line no operating
 *    company can have at zero (revenue, depreciation, total assets...), become null with an INFO issue.
 *  - "Other Income" includes exceptional items; the "Exceptional Items" row is a breakdown of it.
 *  - "Total Borrowings" includes lease liabilities.
 *  - Fiscal years print as "FY26" (year to March) or "Dec'25" (calendar-year companies).
 */
import {
  emptyStatementValues,
  type CompanyLayout,
  type CompanyStatements,
  type DataQualityIssue,
  type IsoDate,
  type PeriodKind,
  type Provenance,
  type StatementBasis,
  type StatementField,
  type StatementPeriod,
} from "@fd/core";
import { ProviderResponseError } from "../mcp/types.js";
import { parseMarkdownTables, parseNumberCell, type MarkdownTable } from "./markdown.js";

const PNL: Record<string, StatementField> = {
  Revenue: "revenue",
  "Interest Expended": "interestExpended",
  Expenses: "expenses",
  "Employee Cost": "employeeCost",
  "Material Cost": "materialCost",
  "Manufacturing Cost": "manufacturingCost",
  "Operating Profit": "operatingProfit",
  "Financing Profit": "financingProfit",
  "Other Income": "otherIncome",
  "Exceptional Items": "exceptionalItems",
  "Interest Expense": "interest",
  Depreciation: "depreciation",
  PBT: "pbt",
  Tax: "tax",
  PAT: "pat",
  "EPS (₹)": "eps",
};

const BALANCE_SHEET: Record<string, StatementField> = {
  "Equity Capital": "equityCapital",
  Reserves: "reserves",
  Deposits: "deposits",
  Borrowings: "totalBorrowings",
  "Total Borrowings": "totalBorrowings",
  "Short Term Borrowings": "shortTermBorrowings",
  "Long Term Borrowings": "longTermBorrowings",
  "Total Lease Liabilities": "leaseLiabilities",
  "Current Liabilities": "currentLiabilities",
  "Trade Payables": "tradePayables",
  "Non Current Liabilities": "nonCurrentLiabilities",
  "Other Liabilities": "otherLiabilities",
  "Total Liabilities": "totalLiabilities",
  "Current Assets": "currentAssets",
  Inventories: "inventories",
  "Trade Receivables": "receivables",
  "Cash Equivalents": "cash",
  "Other Current Assets": "otherCurrentAssets",
  "Non Current Assets": "nonCurrentAssets",
  "Property Plant and Equipment": "ppe",
  CWIP: "cwip",
  "Fixed Assets": "fixedAssets",
  Investments: "investments",
  Advances: "advances",
  "Other Assets": "otherAssets",
  "Total Assets": "totalAssets",
};

const CASH_FLOW: Record<string, StatementField> = {
  "Operating Cash Flow": "cfo",
  "Tax Paid": "taxPaid",
  "Working Capital Changes": "workingCapitalChanges",
  "Investing Cash Flow": "cfi",
  "Fixed Assets Purchased": "fixedAssetsPurchased",
  "Fixed Assets Sold": "fixedAssetsSold",
  "Investments Purchased": "investmentsPurchased",
  "Investments Sold": "investmentsSold",
  "Interest Received": "interestReceived",
  "Dividends Received": "dividendsReceived",
  "Financing Cash Flow": "cff",
  "Interest Paid": "interestPaid",
  "Dividends Paid": "dividendsPaid",
  "Net Cash Flow": "netCashFlow",
};

/**
 * Lines we read but do not model: breakdowns already covered by a modelled subtotal, a duplicate PBT, and
 * "Other Non Current Liabilities", whose values match other *current* liabilities in the recorded data.
 */
const KNOWN_UNMODELLED = new Set([
  "Lease Liabilities (current)",
  "Lease Liabilities (non-current)",
  "Other Non Current Liabilities",
  "Right of Use Assets",
  "Other Non Current Assets",
  "Other Fixed Assets",
  "Profit Before Tax",
]);

/** Printed ratios and subtotals: kept in `reported` for reconciliation, never used as inputs. */
const isReportedRatio = (label: string) => /%$/.test(label) || label === "Free Cash Flow";

/** No operating company reports these as exactly zero; a printed 0 means the value is missing. */
const ZERO_MEANS_MISSING: ReadonlySet<StatementField> = new Set([
  "revenue",
  "expenses",
  "depreciation",
  "totalAssets",
  "totalLiabilities",
  "equityCapital",
]);

const SECTIONS: Array<{ match: RegExp; labels: Record<string, StatementField> }> = [
  { match: /profit\s*&\s*loss|quarterly results/i, labels: PNL },
  { match: /balance sheet/i, labels: BALANCE_SHEET },
  { match: /cash flow/i, labels: CASH_FLOW },
];

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function lastDayOfMonth(year: number, month: number): IsoDate {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/**
 * Reads the period labels the source prints. Fiscal years labelled "FYnn" end in March (the Indian default);
 * companies with other year ends are labelled by month ("Dec'25"). Quarters "Qn FYnn" count from April.
 */
export function parsePeriodLabel(
  label: string,
  frequency: "ANNUAL" | "QUARTERLY",
): { kind: PeriodKind; periodEnd: IsoDate | null } | null {
  const s = label.trim();
  if (/^TTM$/i.test(s)) return { kind: "TTM", periodEnd: null };
  const inBrackets = /\(([A-Za-z]{3})[a-z]*\s+(\d{4})\)/.exec(s);
  if (inBrackets && MONTHS[inBrackets[1]!.toLowerCase()]) {
    return { kind: "Q", periodEnd: lastDayOfMonth(Number(inBrackets[2]), MONTHS[inBrackets[1]!.toLowerCase()]!) };
  }
  let m = /^FY\s?'?(\d{2}|\d{4})$/i.exec(s);
  if (m) return { kind: "FY", periodEnd: lastDayOfMonth(fullYear(m[1]!), 3) };
  m = /^Q([1-4])\s*FY\s?'?(\d{2}|\d{4})$/i.exec(s);
  if (m) {
    // Q4 ends in March of the fiscal year; each earlier quarter ends three months before the next.
    const total = fullYear(m[2]!) * 12 + 2 - 3 * (4 - Number(m[1]));
    return { kind: "Q", periodEnd: lastDayOfMonth(Math.floor(total / 12), (total % 12) + 1) };
  }
  m = /^([A-Za-z]{3})[a-z]*\s?'?\s?(\d{2}|\d{4})$/.exec(s);
  if (m && MONTHS[m[1]!.toLowerCase()]) {
    return { kind: frequency === "ANNUAL" ? "FY" : "Q", periodEnd: lastDayOfMonth(fullYear(m[2]!), MONTHS[m[1]!.toLowerCase()]!) };
  }
  return null;
}

export interface ResolvedCompany {
  requested: string;
  name: string;
  sourceKey: string;
  ticker: string;
}

/** Reads the `Companies: "X" → Name (companyKey N, TICKER)` line(s) the StockScans tools start with. */
export function resolveCompanies(text: string): ResolvedCompany[] {
  const out: ResolvedCompany[] = [];
  const re = /"([^"]+)"\s*→\s*(.+?)\s*\(companyKey\s*(\d+),\s*([A-Za-z0-9&.-]+)\)/g;
  for (const m of text.matchAll(re)) out.push({ requested: m[1]!, name: m[2]!, sourceKey: m[3]!, ticker: m[4]! });
  return out;
}

function layoutOf(text: string): CompanyLayout {
  const m = /follow the (\w+) format/i.exec(text);
  const kind = m?.[1]?.toLowerCase();
  if (kind === "bank") return "BANK";
  if (kind === "nbfc") return "NBFC";
  if (kind && /insur/.test(kind)) return "INSURER";
  return "INDUSTRIAL";
}

export interface ParsedStatements {
  statements: CompanyStatements;
  issues: DataQualityIssue[];
}

/** Parses one getFinancialStatements response (annual or quarterly). Throws when the response has no statements. */
export function parseStatementsMarkdown(text: string, provenance: Provenance, symbolHint?: string): ParsedStatements {
  const company = resolveCompanies(text)[0] ?? null;
  const heading = /—\s*(Consolidated|Standalone)\s+(annual|quarterly)\s+financials/i.exec(text);
  if (!heading) throw new ProviderResponseError("getFinancialStatements", `no statements heading in: ${text.slice(0, 200)}`);
  const basis: StatementBasis = heading[1]!.toLowerCase() === "standalone" ? "STANDALONE" : "CONSOLIDATED";
  const frequency = heading[2]!.toLowerCase() === "quarterly" ? "QUARTERLY" : "ANNUAL";
  const symbol = company?.ticker ?? symbolHint ?? "UNKNOWN";
  const issues: DataQualityIssue[] = [];
  const issue = (code: string, severity: DataQualityIssue["severity"], message: string, date: IsoDate | null = null, key = symbol) =>
    issues.push({ entity: "FUNDAMENTAL", key, date, code, severity, message });

  const periods = new Map<string, StatementPeriod>();
  const unmapped = new Set<string>();
  let readAny = false;

  for (const table of parseMarkdownTables(text)) {
    const section = SECTIONS.find((s) => table.heading && s.match.test(table.heading));
    if (!section) continue;
    readAny = true;
    const labels = table.columns.slice(1);
    const columnPeriods = labels.map((label) => {
      const existing = periods.get(label);
      if (existing) return existing;
      const parsed = parsePeriodLabel(label, frequency);
      if (!parsed) {
        issue("UNKNOWN_PERIOD_LABEL", "WARNING", `Column "${label}" is not a period this parser understands; skipped.`);
        return null;
      }
      const p: StatementPeriod = { label, kind: parsed.kind, periodEnd: parsed.periodEnd, values: emptyStatementValues(), reported: {} };
      periods.set(label, p);
      return p;
    });
    readRows(table, section.labels, columnPeriods, unmapped);
  }
  if (!readAny) throw new ProviderResponseError("getFinancialStatements", `no statement tables for ${symbol}`);
  for (const label of unmapped) issue("UNMAPPED_LINE_ITEM", "INFO", `Line "${label}" is not modelled and was not read.`);

  const ordered = [...periods.values()].sort((a, b) => {
    if (a.kind === "TTM") return 1;
    if (b.kind === "TTM") return -1;
    return (a.periodEnd ?? "").localeCompare(b.periodEnd ?? "");
  });
  applyZeroRules(ordered, (field, p) =>
    issue("ZERO_AS_MISSING", "INFO", `${field} printed as 0 for ${p.label}; treated as not published.`, p.periodEnd, `${symbol}:${field}`),
  );
  const layout = layoutOf(text);
  checkIdentities(ordered, layout, (code, p, message) => issue(code, "WARNING", message, p.periodEnd));

  return {
    statements: {
      symbol,
      companyName: company?.name ?? null,
      sourceKey: company?.sourceKey ?? null,
      layout,
      basis,
      frequency,
      periods: ordered,
      provenance,
    },
    issues,
  };
}

function readRows(
  table: MarkdownTable,
  labels: Record<string, StatementField>,
  columnPeriods: Array<StatementPeriod | null>,
  unmapped: Set<string>,
): void {
  for (const row of table.rows) {
    const label = (row[0] ?? "").trim();
    if (label === "") continue;
    const field = labels[label];
    const reported = !field && isReportedRatio(label);
    if (!field && !reported) {
      if (!KNOWN_UNMODELLED.has(label)) unmapped.add(label);
      continue;
    }
    columnPeriods.forEach((p, i) => {
      if (!p) return;
      const value = parseNumberCell(row[i + 1]);
      if (field) {
        if (p.values[field] == null) p.values[field] = value;
      } else {
        p.reported[label] = value;
      }
    });
  }
}

function applyZeroRules(periods: StatementPeriod[], onChange: (field: StatementField, p: StatementPeriod) => void): void {
  const lastFiscal = [...periods].reverse().find((p) => p.kind !== "TTM") ?? null;
  for (const p of periods) {
    for (const field of Object.keys(p.values) as StatementField[]) {
      if (p.values[field] !== 0) continue;
      const ttmGap = p.kind === "TTM" && lastFiscal != null && (lastFiscal.values[field] ?? 0) !== 0;
      if (ZERO_MEANS_MISSING.has(field) || ttmGap) {
        p.values[field] = null;
        onChange(field, p);
      }
    }
  }
}

const close = (a: number, b: number, rel: number, abs: number) => Math.abs(a - b) <= Math.max(abs, rel * Math.abs(b));

/** Arithmetic checks that catch misaligned columns or mislabelled rows. */
function checkIdentities(
  periods: StatementPeriod[],
  layout: CompanyLayout,
  onFail: (code: string, p: StatementPeriod, message: string) => void,
): void {
  for (const p of periods) {
    const v = p.values;
    if (v.pbt != null && v.otherIncome != null && v.depreciation != null) {
      const lender = layout === "BANK" || layout === "NBFC";
      const implied = lender
        ? v.financingProfit != null ? v.financingProfit + v.otherIncome - v.depreciation : null
        : v.operatingProfit != null && v.interest != null ? v.operatingProfit + v.otherIncome - v.interest - v.depreciation : null;
      if (implied != null && !close(implied, v.pbt, 0.02, 5)) {
        onFail("PNL_IDENTITY_MISMATCH", p, `${p.label}: operating lines imply PBT ${implied.toFixed(1)} but PBT is ${v.pbt}.`);
      }
    }
    if (v.pbt != null && v.tax != null && v.pat != null && !close(v.pbt - v.tax, v.pat, 0.02, 5)) {
      onFail("PAT_IDENTITY_MISMATCH", p, `${p.label}: PBT − tax = ${(v.pbt - v.tax).toFixed(1)} but PAT is ${v.pat} (minorities or associates?).`);
    }
    if (v.totalAssets != null && v.totalLiabilities != null && !close(v.totalAssets, v.totalLiabilities, 0.005, 1)) {
      onFail("BALANCE_SHEET_MISMATCH", p, `${p.label}: total assets ${v.totalAssets} ≠ total liabilities and equity ${v.totalLiabilities}.`);
    }
  }
}
