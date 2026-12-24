/**
 * DalalOS's company financials (REST's GET /v1/stocks/{symbol}/financials, or the MCP tool get_financials, which answers
 * the same) into the provider-independent bundle the engine in
 * @fd/quant reads.
 *
 * What DalalOS gives (dalalos.in/data-api/company-financials), per company by NSE symbol, newest period first, up to
 * 20 periods (the free plan: 3 years of history):
 *  - data: nse_symbol, bse_code, company_type, statement_type ("consolidated" where the company files consolidated
 *    results, else "standalone"), periods[], ttm, growth.
 *  - each period: period_end, fiscal_label ("Q2 FY27"), filed_at, source ("bse-xbrl"), source_document_url, and the
 *    sections income, balance_sheet (half-year and annual periods), cash_flow (annual periods) and ratios.
 *  - amounts in rupees; ratios as fractions (0.2753 = 27.53%).
 *
 * Choices (each one is applied where it is made):
 *  - Two credits a company: the annual periods, then the quarters (skipped when DalalOS has no annual periods).
 *    Shareholding costs a third credit and is not read: on the free plan's credits the statements of more companies
 *    come first.
 *  - Amounts become ₹ crore (÷ 1e7). Field names are matched against the lists below; a field that matches none is
 *    kept as reported only, and its name (never its value) is counted in the run's log.
 *  - EBITDA: DalalOS's `ebitda` is before other income (its ebitda_margin is ebitda ÷ revenue from operations, and
 *    other income is a line of its own), the engine's operatingProfit. `operating_profit_ex_other_income` wins when
 *    DalalOS gives it.
 *  - Capex and dividends paid are outflows: stored negative, whatever sign DalalOS prints.
 *  - EPS: each period's EPS is on the share basis of its own filing (filed_at, else 60 days after the period). A
 *    recorded bonus issue or split after that date rescales it to the retrieval date. A period whose implied share
 *    count (profit ÷ EPS) then still differs from the latest period's by more than half is left without EPS.
 *  - Share count: DalalOS's balance_sheet.shares_outstanding when its unit (shares, lakh or crore) agrees within half
 *    with the count implied by the latest period's profit to owners ÷ EPS (after the EPS restatement: today's share
 *    basis; the latest quarter when its EPS is at least ₹1, else the latest year); otherwise the implied count, a
 *    weighted average that misses shares issued since. The snapshot's metrics say which.
 *  - Lenders (company_type bank, NBFC, insurer): interest income is the revenue and interest expense the interest
 *    expended; borrowings and EBITDA are not used (net interest income and provisions are kept as reported).
 *  - The quarters are used only on the annual periods' basis (consolidated or standalone); otherwise they are left
 *    out, so the TTM figures never mix bases.
 */
import {
  addDays, emptyStatementValues, istDate, perShareBasisFactor,
  type CompanyLayout, type CompanySnapshot, type CompanyStatements, type FundamentalsBundle, type IsoDate, type Provenance, type ShareAction,
  type StatementBasis, type StatementField, type StatementPeriod, type StatementValues,
} from "@fd/core";
import { BUNDLE_QUARTERS, BUNDLE_YEARS, fiscalYearLabel, quarterLabel } from "../nse/filings/assemble.js";
import { DalalosError, type DalalosPeriodType, type DalalosReader } from "./client.js";

/** DalalOS's answers for one company, as received (the `data` of each envelope; null when DalalOS had nothing). */
export interface DalalosCompanyRaw {
  annual: unknown;
  quarterly: unknown;
}

/** Periods asked for: as many annual periods as the plan allows, and 12 quarters. */
export const DALALOS_ANNUAL_LIMIT = 20;
export const DALALOS_QUARTER_LIMIT = 12;

/**
 * Reads one company: the annual periods, then the quarters. Null when DalalOS has nothing for the company (a 404 or
 * no_data costs no credit). A refused key, a used-up month, a 429 and an outage are thrown.
 */
export async function readDalalosCompany(client: DalalosReader, symbol: string): Promise<DalalosCompanyRaw | null> {
  const part = async (periodType: DalalosPeriodType, limit: number): Promise<unknown> => {
    try {
      return await client.financials(symbol, periodType, limit);
    } catch (e) {
      if (e instanceof DalalosError && e.problem === "not_found") return null;
      throw e;
    }
  };
  const annual = await part("annual", DALALOS_ANNUAL_LIMIT);
  if (!arr(rec(annual)?.periods).length) return null;
  const quarterly = await part("quarterly", DALALOS_QUARTER_LIMIT);
  return { annual, quarterly };
}

// ------------------------------------------------------------------ parsing helpers

const rec = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** A number as DalalOS sends it (a JSON number; a numeric string is accepted too). Null for anything else. */
export function dalalosNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^\s*-?\d+(\.\d+)?(e[+-]?\d+)?\s*$/i.test(v)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** "2026-09-30" or "2026-09-30T…" -> the date. Null for anything else. */
export function dalalosDate(v: unknown): IsoDate | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v.trim());
  return m ? m[1]! : null;
}

const toCrore = (rupees: number) => Math.round((rupees / 1e7) * 1e4) / 1e4;

/** The statements' layout from DalalOS's company_type ("general" for most companies). */
export function layoutFromCompanyType(type: unknown): CompanyLayout {
  const t = typeof type === "string" ? type.toLowerCase() : "";
  if (/\bbank/.test(t)) return "BANK";
  if (/insur/.test(t)) return "INSURER";
  if (/nbfc|financ|lend|housing/.test(t)) return "NBFC";
  return "INDUSTRIAL";
}

type Section = "income" | "balance_sheet" | "cash_flow";
interface FieldRule {
  field: StatementField;
  /** The field for lenders and insurers, when the name means something else in their statements. */
  lenderField?: StatementField;
  perShare?: boolean;
  /** For non-lenders only (lenders' statements give the line another meaning). */
  industrialOnly?: boolean;
  lenderOnly?: boolean;
  /** An outflow: stored negative. */
  outflow?: boolean;
}

/** DalalOS field names that are statement fields, in order of preference within a field. */
const FIELDS: Record<Section, Record<string, FieldRule>> = {
  income: {
    revenue_from_operations: { field: "revenue" },
    total_revenue_from_operations: { field: "revenue" },
    revenue: { field: "revenue" },
    net_sales: { field: "revenue" },
    // lenders: DalalOS gives interest income in place of revenue ("Banks and NBFCs return interest income, net
    // interest income and GNPA/NNPA in place of a generic revenue and EBITDA")
    interest_income: { field: "revenue", lenderOnly: true },
    other_income: { field: "otherIncome" },
    operating_profit_ex_other_income: { field: "operatingProfit", industrialOnly: true },
    ebitda: { field: "operatingProfit", industrialOnly: true },
    total_expenses: { field: "expenses", industrialOnly: true },
    expenses: { field: "expenses", industrialOnly: true },
    employee_benefit_expense: { field: "employeeCost", industrialOnly: true },
    employee_benefits_expense: { field: "employeeCost", industrialOnly: true },
    employee_cost: { field: "employeeCost", industrialOnly: true },
    cost_of_materials_consumed: { field: "materialCost", industrialOnly: true },
    finance_costs: { field: "interest", lenderField: "interestExpended" },
    finance_cost: { field: "interest", lenderField: "interestExpended" },
    interest_expense: { field: "interest", lenderField: "interestExpended" },
    interest_expended: { field: "interestExpended", lenderOnly: true },
    depreciation_and_amortisation: { field: "depreciation", industrialOnly: true },
    depreciation_and_amortization: { field: "depreciation", industrialOnly: true },
    depreciation: { field: "depreciation", industrialOnly: true },
    exceptional_items: { field: "exceptionalItems" },
    profit_before_tax: { field: "pbt" },
    pbt: { field: "pbt" },
    pretax_income: { field: "pbt" },
    tax_expense: { field: "tax" },
    total_tax_expense: { field: "tax" },
    tax: { field: "tax" },
    net_income: { field: "pat" },
    profit_after_tax: { field: "pat" },
    net_profit: { field: "pat" },
    eps: { field: "eps", perShare: true },
    eps_basic: { field: "eps", perShare: true },
    basic_eps: { field: "eps", perShare: true },
  },
  balance_sheet: {
    total_assets: { field: "totalAssets" },
    stockholders_equity: { field: "totalEquity" },
    shareholders_equity: { field: "totalEquity" },
    total_equity: { field: "totalEquity" },
    share_capital: { field: "equityCapital" },
    equity_share_capital: { field: "equityCapital" },
    other_equity: { field: "reserves" },
    reserves_and_surplus: { field: "reserves" },
    reserves: { field: "reserves" },
    total_debt: { field: "totalBorrowings", industrialOnly: true },
    total_borrowings: { field: "totalBorrowings", industrialOnly: true },
    borrowings: { field: "totalBorrowings", industrialOnly: true },
    long_term_borrowings: { field: "longTermBorrowings", industrialOnly: true },
    non_current_borrowings: { field: "longTermBorrowings", industrialOnly: true },
    short_term_borrowings: { field: "shortTermBorrowings", industrialOnly: true },
    current_borrowings: { field: "shortTermBorrowings", industrialOnly: true },
    lease_liabilities: { field: "leaseLiabilities" },
    deposits: { field: "deposits", lenderOnly: true },
    cash: { field: "cash" },
    cash_and_cash_equivalents: { field: "cash" },
    cash_and_equivalents: { field: "cash" },
    current_assets: { field: "currentAssets" },
    total_current_assets: { field: "currentAssets" },
    current_liabilities: { field: "currentLiabilities" },
    total_current_liabilities: { field: "currentLiabilities" },
    non_current_assets: { field: "nonCurrentAssets" },
    total_non_current_assets: { field: "nonCurrentAssets" },
    non_current_liabilities: { field: "nonCurrentLiabilities" },
    total_non_current_liabilities: { field: "nonCurrentLiabilities" },
    inventories: { field: "inventories", industrialOnly: true },
    inventory: { field: "inventories", industrialOnly: true },
    trade_receivables: { field: "receivables", industrialOnly: true },
    receivables: { field: "receivables", industrialOnly: true },
    trade_payables: { field: "tradePayables", industrialOnly: true },
    payables: { field: "tradePayables", industrialOnly: true },
    property_plant_and_equipment: { field: "ppe" },
    capital_work_in_progress: { field: "cwip" },
    investments: { field: "investments" },
  },
  cash_flow: {
    operating_cash_flow: { field: "cfo" },
    cash_from_operations: { field: "cfo" },
    net_cash_from_operating_activities: { field: "cfo" },
    cfo: { field: "cfo" },
    investing_cash_flow: { field: "cfi" },
    cash_from_investing: { field: "cfi" },
    net_cash_from_investing_activities: { field: "cfi" },
    cfi: { field: "cfi" },
    financing_cash_flow: { field: "cff" },
    cash_from_financing: { field: "cff" },
    net_cash_from_financing_activities: { field: "cff" },
    cff: { field: "cff" },
    capex: { field: "fixedAssetsPurchased", outflow: true },
    capital_expenditure: { field: "fixedAssetsPurchased", outflow: true },
    purchase_of_fixed_assets: { field: "fixedAssetsPurchased", outflow: true },
    dividends_paid: { field: "dividendsPaid", outflow: true },
    net_cash_flow: { field: "netCashFlow" },
    net_change_in_cash: { field: "netCashFlow" },
  },
};

const LENDERS: ReadonlySet<CompanyLayout> = new Set(["BANK", "NBFC", "INSURER"]);

interface Parsed {
  end: IsoDate;
  /** The day the period's figures were filed (their share basis), else 60 days after the period. */
  basisDate: IsoDate;
  values: StatementValues;
  reported: Record<string, number | null>;
  /** Profit to the owners where DalalOS gives it, for the EPS check. */
  ownersProfit: number | null;
  /** balance_sheet.shares_outstanding as DalalOS sends it (unit checked against profit ÷ EPS before use). */
  sharesRaw: number | null;
}

interface ParseResult {
  periods: Parsed[];
  basis: StatementBasis | null;
  layout: CompanyLayout;
  mappedValues: number;
}

function parsePeriods(data: unknown, unmapped: Set<string>): ParseResult {
  const d = rec(data);
  const layout = layoutFromCompanyType(d?.company_type);
  const lender = LENDERS.has(layout);
  const st = typeof d?.statement_type === "string" ? d.statement_type.toLowerCase() : "";
  const basis: StatementBasis | null = st === "consolidated" ? "CONSOLIDATED" : st === "standalone" ? "STANDALONE" : null;
  const byEnd = new Map<IsoDate, Parsed>();
  let mappedValues = 0;
  for (const raw of arr(d?.periods)) {
    const p = rec(raw);
    const end = dalalosDate(p?.period_end);
    if (!p || !end || byEnd.has(end)) continue;
    const filed = dalalosDate(p.filed_at);
    const out: Parsed = { end, basisDate: filed && filed >= end ? filed : addDays(end, 60), values: emptyStatementValues(), reported: {}, ownersProfit: null, sharesRaw: null };
    for (const section of ["income", "balance_sheet", "cash_flow"] as const) {
      const s = rec(p[section]);
      if (!s) continue;
      // fields in the order of FIELDS, so the preferred name wins when DalalOS gives two for one field
      const names = Object.keys(s);
      const ordered = [...Object.keys(FIELDS[section]).filter((k) => k in s), ...names.filter((k) => !(k in FIELDS[section]))];
      for (const name of ordered) {
        const n = dalalosNumber(s[name]);
        if (s[name] != null && n == null) continue; // nested objects and text are not figures
        const rule = FIELDS[section][name];
        const field = rule && lender && rule.lenderField ? rule.lenderField : rule?.field;
        const usable = rule && field && (lender && rule.lenderField ? true : !(rule.industrialOnly && lender) && !(rule.lenderOnly && !lender));
        if (section === "balance_sheet" && name === "shares_outstanding") {
          out.sharesRaw = n;
          continue;
        }
        const v = n == null ? null : rule?.perShare ? n : toCrore(n);
        if (name === "net_income_owners") {
          out.ownersProfit = v;
          out.reported["Net profit to owners"] = v;
          continue;
        }
        if (!usable) {
          unmapped.add(`${section}.${name}`);
          out.reported[`${section}.${name}`] = v;
          continue;
        }
        if (out.values[field!] != null) {
          out.reported[`${section}.${name}`] = v;
          continue;
        }
        if (v == null) continue;
        out.values[field!] = rule.outflow ? -Math.abs(v) : v;
        mappedValues++;
      }
    }
    const ratios = rec(p.ratios);
    for (const [k, x] of Object.entries(ratios ?? {})) {
      const n = dalalosNumber(x);
      if (n != null) out.reported[`${k.replace(/_/g, " ")} %`] = Math.round(n * 1e6) / 1e4;
    }
    byEnd.set(end, out);
  }
  return { periods: [...byEnd.values()].sort((a, b) => a.end.localeCompare(b.end)), basis, layout, mappedValues };
}

/** Implied share count (any unit) from profit and EPS; null when either is too small to tell or their signs differ. */
function impliedShares(profit: number | null, eps: number | null): number | null {
  if (profit == null || eps == null || Math.abs(eps) < 0.05 || Math.abs(profit) < 0.5 || Math.sign(profit) !== Math.sign(eps)) return null;
  return profit / eps;
}

/** Puts every period's EPS on the share basis of the retrieval date (see the module comment), or leaves it out. */
function restateEps(periods: Parsed[], actions: readonly ShareAction[], retrieved: IsoDate, what: string, notes: string[]): void {
  let restated = 0;
  for (const p of periods) {
    if (p.values.eps == null) continue;
    const f = perShareBasisFactor(p.basisDate, retrieved, actions);
    if (f !== 1) {
      p.values.eps = Math.round(p.values.eps * f * 1e4) / 1e4;
      restated++;
    }
  }
  if (restated) notes.push(`${what}: EPS of ${restated} period(s) restated for a bonus issue or split after their filing`);
  const ref = [...periods].reverse().map((p) => impliedShares(p.ownersProfit ?? p.values.pat, p.values.eps)).find((x) => x != null) ?? null;
  if (ref == null) return;
  let dropped = 0;
  for (const p of periods) {
    const s = impliedShares(p.ownersProfit ?? p.values.pat, p.values.eps);
    if (s == null) continue;
    const r = s / ref;
    if (r > 1.5 || r < 2 / 3) {
      p.values.eps = null;
      dropped++;
    }
  }
  if (dropped) notes.push(`${what}: EPS of ${dropped} period(s) left out: their share basis does not match the latest period's`);
}

// ------------------------------------------------------------------ assembly

export interface DalalosAssembleInput {
  symbol: string;
  companyName: string | null;
  raw: DalalosCompanyRaw;
  /** ISO timestamp of the reading. */
  retrievedAt: string;
  runId: string | null;
  /** The company's corporate actions (bonus issues and splits are used). */
  actions: readonly ShareAction[];
}

export interface DalalosAssembled {
  bundle: FundamentalsBundle | null;
  basis: StatementBasis;
  layout: CompanyLayout;
  latestPeriod: IsoDate | null;
  /** What the assembly left out or derived (counted in the run's log). */
  notes: string[];
  /** Field names that are not mapped, as "section.name" (names only: for the run's log). */
  unmapped: string[];
  mappedValues: number;
}

const hasValues = (v: StatementValues) => Object.values(v).some((x) => x != null);

export function assembleDalalosBundle(input: DalalosAssembleInput): DalalosAssembled {
  const { symbol, raw } = input;
  const notes: string[] = [];
  const unmapped = new Set<string>();
  const retrieved = istDate(new Date(input.retrievedAt));
  const provenance = (tool: string): Provenance => ({ source: "DALALOS_API", tool, retrievedAt: input.retrievedAt, exchangeTimestamp: null, ingestionRunId: input.runId });
  const a = rec(raw.annual);
  const sourceKey = typeof a?.bse_code === "string" && a.bse_code ? a.bse_code : typeof a?.bse_code === "number" ? String(a.bse_code) : null;

  const annualParsed = parsePeriods(raw.annual, unmapped);
  const basis: StatementBasis = annualParsed.basis ?? "CONSOLIDATED";
  if (!annualParsed.basis) notes.push("statement_type not given: taken as consolidated");
  const layout = annualParsed.layout;
  let mappedValues = annualParsed.mappedValues;

  const fy = annualParsed.periods.filter((p) => hasValues(p.values)).slice(-BUNDLE_YEARS);
  restateEps(fy, input.actions, retrieved, "annual", notes);
  const annualPeriods: StatementPeriod[] = fy.map((p) => ({ label: fiscalYearLabel(p.end), kind: "FY", periodEnd: p.end, values: p.values, reported: p.reported }));
  const annual: CompanyStatements | null = annualPeriods.length
    ? {
        symbol, companyName: input.companyName, sourceKey, layout, basis, frequency: "ANNUAL", periods: annualPeriods,
        provenance: provenance("GET /v1/stocks/{symbol}/financials?period_type=annual"),
      }
    : null;

  let quarterly: CompanyStatements | null = null;
  let qsUsed: Parsed[] = [];
  if (raw.quarterly) {
    const q = parsePeriods(raw.quarterly, unmapped);
    if (q.basis && q.basis !== basis) {
      notes.push(`quarters left out: they are ${q.basis.toLowerCase()}, the annual periods ${basis.toLowerCase()}`);
    } else {
      mappedValues += q.mappedValues;
      const qs = q.periods.filter((p) => hasValues(p.values)).slice(-BUNDLE_QUARTERS);
      restateEps(qs, input.actions, retrieved, "quarters", notes);
      qsUsed = qs;
      if (qs.length) {
        quarterly = {
          symbol, companyName: input.companyName, sourceKey, layout, basis, frequency: "QUARTERLY",
          periods: qs.map((p) => ({ label: quarterLabel(p.end), kind: "Q", periodEnd: p.end, values: p.values, reported: p.reported })),
          provenance: provenance("GET /v1/stocks/{symbol}/financials?period_type=quarterly"),
        };
      }
    }
  }

  // DalalOS's own growth figures, labelled as DalalOS's, for the snapshot's metrics.
  const metrics: Record<string, number | string | null> = {};
  for (const [item, g] of Object.entries(rec(a?.growth) ?? {})) {
    for (const [k, x] of Object.entries(rec(g) ?? {})) {
      const n = dalalosNumber(x);
      if (n != null) metrics[`DalalOS ${item.replace(/_/g, " ")} growth ${k.replace(/_/g, " ")} %`] = Math.round(n * 1e6) / 1e4;
    }
  }
  if (typeof a?.company_type === "string") metrics["DalalOS company type"] = a.company_type;
  const sharesFrom = (p: Parsed | undefined, minEps: number) => {
    const eps = p?.values.eps ?? null;
    if (eps == null || Math.abs(eps) < minEps) return null;
    const crore = impliedShares(p!.ownersProfit ?? p!.values.pat, eps);
    return crore == null ? null : Math.round(crore * 1e7);
  };
  const implied = sharesFrom(qsUsed.at(-1), 1) ?? sharesFrom(fy.at(-1), 0.05);
  // DalalOS's own count, from the latest period that has one, when its unit can be told from the implied count.
  const latestRaw = [...qsUsed, ...fy].filter((p) => p.sharesRaw != null && p.sharesRaw > 0).sort((x, y) => x.end.localeCompare(y.end)).at(-1)?.sharesRaw ?? null;
  const reportedCount = latestRaw != null && implied != null ? ([1, 1e5, 1e7].map((u) => latestRaw * u).find((c) => c / implied > 2 / 3 && c / implied < 1.5) ?? null) : null;
  const sharesOutstanding = reportedCount != null ? Math.round(reportedCount) : implied;
  if (reportedCount != null) metrics["Share count (DalalOS)"] = Math.round(reportedCount);
  else if (implied != null) metrics["Share count implied by profit ÷ EPS (latest period)"] = implied;
  if (latestRaw != null && reportedCount == null) notes.push("DalalOS's share count left out: its unit could not be checked against profit ÷ EPS");
  const snapshot: CompanySnapshot | null = annual || quarterly
    ? {
        symbol, companyName: input.companyName, sector: null, industry: null,
        sharesOutstanding, sharesOneYearBack: null, sharesTwoYearsBack: null, marketCapCr: null, closePrice: null,
        dividendCr: null, pledgedPct: null, lastResultDate: null, nextResultDate: null,
        peMedian3y: null, peMedian5y: null, peMedian10y: null, industryPeMedian: null,
        metrics,
        provenance: provenance("GET /v1/stocks/{symbol}/financials (growth; share count derived)"),
      }
    : null;

  const latestPeriod = [annualPeriods.at(-1)?.periodEnd, quarterly?.periods.at(-1)?.periodEnd].filter((x): x is IsoDate => !!x).sort().at(-1) ?? null;
  const bundle: FundamentalsBundle | null = annual || quarterly ? { symbol, annual, quarterly, snapshot, shareholding: null, assetQuality: null, peers: null } : null;
  return { bundle, basis, layout, latestPeriod, notes, unmapped: [...unmapped].sort(), mappedValues };
}
