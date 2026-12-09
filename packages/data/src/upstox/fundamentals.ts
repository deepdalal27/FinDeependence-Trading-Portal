/**
 * Upstox's fundamentals API (launched May 2026) into the provider-independent bundle the engine in @fd/quant reads.
 *
 * What Upstox gives, per company by ISIN (amounts in the unit `units_in` names, usually crore; newest period first):
 *  - income statement: a summary by category (revenue, operating_profit, net_profit), yearly or quarterly; with
 *    fs=true also the full annual statement (Revenue, Other Income, Total Revenue, Total Expenses, Profit Before Tax,
 *    Tax, Profit After Tax, EPS - Basic, EPS - Diluted).
 *  - balance sheet: the full annual statement (Non-Current Assets, Current Assets, Total Assets, Current Liabilities,
 *    Non-Current Liabilities, Equity Capital, Total Equity & Liabilities).
 *  - cash flow: the full annual statement (operating, investing, financing, working-capital change, closing cash).
 *  - shareholding by category, key ratios (company and sector), company profile (sector).
 *
 * Choices (each one is applied where it is made):
 *  - Fiscal years come from the full statements. A line the statements do not print stays null: Upstox's statements
 *    carry no borrowings, finance cost, depreciation or capex, so the metrics that need them say "not published".
 *  - Quarters come from the quarterly summary. A category becomes a statement line only when the yearly summary of
 *    the same category equals that line of the full statement (within 1%) in the latest year both have: revenue ->
 *    revenue, operating_profit -> PBT, net_profit -> PAT. Otherwise the figure is kept as reported only.
 *    Quarters carry no EPS, so P/E uses the latest fiscal year's EPS.
 *  - Upstox's "Equity Capital" line is the balance sheet's equity total (assets less all liabilities): it goes to
 *    totalEquity. When it does not add up that way it is share capital, and the derived total is used instead.
 *  - EPS: Upstox takes each year from the latest annual report that contains it, so years can sit on different share
 *    bases after a bonus issue or a split. Each year's implied share count (PAT ÷ EPS) is compared with the next
 *    year's: a jump that a recorded bonus or split explains rescales the earlier years, and all EPS is then restated
 *    to the share basis on the retrieval date. EPS that cannot be put on one basis is left out, never guessed.
 *  - The share count is not published, so market capitalisation, P/B and EV are not computed (the engine says so).
 *    Upstox's own ratios are kept in the snapshot's metrics, labelled as Upstox's.
 */
import {
  addDays, addMonths, emptyStatementValues, istDate, perShareBasisFactor, shareCountActions,
  type CompanyLayout, type CompanySnapshot, type CompanyStatements, type FundamentalsBundle, type IsoDate, type Provenance,
  type ShareAction, type ShareholdingPattern, type ShareholdingQuarter, type StatementBasis, type StatementField,
  type StatementPeriod, type StatementValues,
} from "@fd/core";
import { BUNDLE_HOLDING_QUARTERS, BUNDLE_QUARTERS, BUNDLE_YEARS, fiscalYearLabel, quarterLabel } from "../nse/filings/assemble.js";
import { UpstoxError, type UpstoxClient } from "./client.js";

// ------------------------------------------------------------------ reading

export type UpstoxBasis = "consolidated" | "standalone";

/** Upstox's answers for one company, as received (the `data` of each envelope; null when Upstox had nothing). */
export interface UpstoxCompanyRaw {
  basis: UpstoxBasis;
  incomeYearly: unknown;
  incomeQuarterly: unknown;
  balance: unknown;
  cash: unknown;
  holdings: unknown;
  ratios: unknown;
  profile: unknown;
  /** Parts Upstox had nothing for (HTTP 400, 404 or 422). */
  missing: string[];
}

const rec = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** The newest period end in a full statement, or null when it has none. */
function latestStatementEnd(data: unknown): IsoDate | null {
  let best: IsoDate | null = null;
  for (const line of arr(rec(data)?.full_statement)) {
    for (const p of arr(rec(line)?.history)) {
      const end = upstoxPeriodEnd(rec(p)?.period);
      if (end && (!best || end > best)) best = end;
    }
  }
  return best;
}

/**
 * Reads one company: the annual income statement first (consolidated, else standalone, or standalone when the
 * consolidated statements stopped more than a year before the standalone ones), then the other six parts on that
 * basis: 7 requests, 8 when the standalone statements are checked too. Null when Upstox has no annual statements.
 * A refused token, a 429 and an outage are thrown; a part Upstox has nothing for is left null.
 */
export async function readUpstoxCompany(client: UpstoxClient, isin: string, now: Date = new Date()): Promise<UpstoxCompanyRaw | null> {
  const base = `/v2/fundamentals/${encodeURIComponent(isin)}`;
  const missing: string[] = [];
  const part = async (name: string, path: string, query: Record<string, string> = {}): Promise<unknown> => {
    try {
      return await client.get(base + path, query);
    } catch (e) {
      if (e instanceof UpstoxError && e.problem === "not_found") {
        missing.push(name);
        return null;
      }
      throw e;
    }
  };
  const annual = (type: UpstoxBasis) => part(`${type} annual income statement`, "/income-statement", { type, time_period: "yearly", fs: "true" });

  let basis: UpstoxBasis = "consolidated";
  let incomeYearly = await annual("consolidated");
  let latest = latestStatementEnd(incomeYearly);
  const today = istDate(now);
  if (!latest || latest < addMonths(today, -24)) {
    const standalone = await annual("standalone");
    const s = latestStatementEnd(standalone);
    if (s && (!latest || latest < addMonths(s, -12))) {
      basis = "standalone";
      incomeYearly = standalone;
      latest = s;
    }
  }
  if (!latest) return null;

  const incomeQuarterly = await part(`${basis} quarterly income statement`, "/income-statement", { type: basis, time_period: "quarterly" });
  const balance = await part(`${basis} balance sheet`, "/balance-sheet", { type: basis, fs: "true" });
  const cash = await part(`${basis} cash flow`, "/cash-flow", { type: basis, fs: "true" });
  const holdings = await part("shareholding", "/share-holdings");
  const ratios = await part("key ratios", "/key-ratios");
  const profile = await part("profile", "/profile");
  return { basis, incomeYearly, incomeQuarterly, balance, cash, holdings, ratios, profile, missing };
}

// ------------------------------------------------------------------ parsing helpers

const MONTH: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** "Mar 2026", "Mar-26", "March 2026" -> the last day of that month. Null for anything else. */
export function upstoxPeriodEnd(label: unknown): IsoDate | null {
  if (typeof label !== "string") return null;
  const m = /^\s*([A-Za-z]{3,9})[\s'’-]*(\d{4}|\d{2})\s*$/.exec(label);
  if (!m) return null;
  const month = MONTH[m[1]!.slice(0, 3).toLowerCase()];
  if (!month) return null;
  const year = m[2]!.length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
  if (year < 1990 || year > 2100) return null;
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** A number as Upstox prints it: 1234.5, "1,234.5", "2.31%", "+10.53%", "(12.5)". Null for blanks, dashes and text. */
export function upstoxNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  let s = v.replace(/[,\s₹%]/g, "");
  let sign = 1;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    s = paren[1]!;
    sign = -1;
  }
  s = s.replace(/^\+/, "");
  if (!/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s) * sign;
  return Number.isFinite(n) ? n : null;
}

const UNIT_IN_CRORE: Record<string, number> = {
  crore: 1, crores: 1, cr: 1, lakh: 0.01, lakhs: 0.01, lac: 0.01, lacs: 0.01, million: 0.1, millions: 0.1, mn: 0.1,
  billion: 100, billions: 100, bn: 100, thousand: 1e-4, thousands: 1e-4,
};

/** Multiplier from the statement's unit to ₹ crore; null when the unit is missing or unknown (the statement is not used). */
export function croreFactor(units: unknown): number | null {
  if (typeof units !== "string") return null;
  const k = units.trim().toLowerCase().replace(/^(in|inr|rs\.?|₹)\s+/, "").replace(/^(inr|rs\.?|₹)\s*/, "");
  return UNIT_IN_CRORE[k] ?? null;
}

/** Lower case, "&" as "and", other punctuation as spaces. */
const norm = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

type Statement = "income" | "balance" | "cash";
interface LineRule {
  field: StatementField;
  /** Per-share figure: not scaled by the statement's unit. */
  perShare?: boolean;
  /** Mapped for non-lenders only (lenders' statements give the line another meaning). */
  industrialOnly?: boolean;
}

/** Full-statement lines that are statement fields. Anything else is kept as reported. */
const LINES: Record<Statement, Record<string, LineRule>> = {
  income: {
    revenue: { field: "revenue" },
    "revenue from operations": { field: "revenue" },
    "net sales": { field: "revenue" },
    "other income": { field: "otherIncome" },
    "total expenses": { field: "expenses", industrialOnly: true },
    "total expenditure": { field: "expenses", industrialOnly: true },
    "employee cost": { field: "employeeCost", industrialOnly: true },
    "employee benefit expenses": { field: "employeeCost", industrialOnly: true },
    "employee benefits expense": { field: "employeeCost", industrialOnly: true },
    "finance cost": { field: "interest", industrialOnly: true },
    "finance costs": { field: "interest", industrialOnly: true },
    depreciation: { field: "depreciation", industrialOnly: true },
    "depreciation and amortisation": { field: "depreciation", industrialOnly: true },
    "depreciation and amortization": { field: "depreciation", industrialOnly: true },
    "depreciation and amortisation expense": { field: "depreciation", industrialOnly: true },
    "depreciation and amortization expense": { field: "depreciation", industrialOnly: true },
    "profit before tax": { field: "pbt" },
    tax: { field: "tax" },
    "tax expense": { field: "tax" },
    "total tax expense": { field: "tax" },
    "profit after tax": { field: "pat" },
    "net profit": { field: "pat" },
    "eps basic": { field: "eps", perShare: true },
    "basic eps": { field: "eps", perShare: true },
  },
  balance: {
    "non current assets": { field: "nonCurrentAssets" },
    "total non current assets": { field: "nonCurrentAssets" },
    "current assets": { field: "currentAssets" },
    "total current assets": { field: "currentAssets" },
    "total assets": { field: "totalAssets" },
    "current liabilities": { field: "currentLiabilities" },
    "total current liabilities": { field: "currentLiabilities" },
    "non current liabilities": { field: "nonCurrentLiabilities" },
    "total non current liabilities": { field: "nonCurrentLiabilities" },
    "total equity and liabilities": { field: "totalLiabilities" },
    "total liabilities and equity": { field: "totalLiabilities" },
    "share capital": { field: "equityCapital" },
    "reserves and surplus": { field: "reserves" },
    "other equity": { field: "reserves" },
    "total equity": { field: "totalEquity" },
    inventories: { field: "inventories", industrialOnly: true },
    inventory: { field: "inventories", industrialOnly: true },
    "trade receivables": { field: "receivables", industrialOnly: true },
    "trade payables": { field: "tradePayables", industrialOnly: true },
    "cash and cash equivalents": { field: "cash" },
    "total borrowings": { field: "totalBorrowings", industrialOnly: true },
    "long term borrowings": { field: "longTermBorrowings", industrialOnly: true },
    "short term borrowings": { field: "shortTermBorrowings", industrialOnly: true },
  },
  cash: {
    "cash flow from operations": { field: "cfo" },
    "cash flow from operating activities": { field: "cfo" },
    "net cash from operating activities": { field: "cfo" },
    "cash flow from investing": { field: "cfi" },
    "cash flow from investing activities": { field: "cfi" },
    "net cash used in investing activities": { field: "cfi" },
    "cash flow from financing": { field: "cff" },
    "cash flow from financing activities": { field: "cff" },
    "net cash used in financing activities": { field: "cff" },
    "total cash flow": { field: "netCashFlow" },
    "net cash flow": { field: "netCashFlow" },
    "change in wc": { field: "workingCapitalChanges" },
    "change in working capital": { field: "workingCapitalChanges" },
    "working capital changes": { field: "workingCapitalChanges" },
  },
};

/** Lines handled by name below (the equity line and the cash flow's closing cash). */
const EQUITY_LINE = "equity capital";
const CLOSING_CASH = new Set(["cash end of the year", "cash at the end of the year", "closing cash", "cash and cash equivalents at the end of the year"]);

const LENDERS: ReadonlySet<CompanyLayout> = new Set(["BANK", "NBFC", "INSURER"]);

/** The statements' layout from Upstox's sector name: lenders and insurers only when the name says so plainly. */
export function layoutFromSector(sector: string | null): CompanyLayout {
  const s = (sector ?? "").toLowerCase();
  if (/\bbanks?\b/.test(s)) return "BANK";
  if (/insurance/.test(s)) return "INSURER";
  if (/nbfc|housing finance|finance\W+housing|term lending|lending|micro ?finance|leasing|hire purchase|gold loan/.test(s)) return "NBFC";
  return "INDUSTRIAL";
}

interface Period {
  values: StatementValues;
  reported: Record<string, number | null>;
}

const close = (a: number | null, b: number | null) => a != null && b != null && Math.abs(a - b) <= Math.max(0.01 * Math.max(Math.abs(a), Math.abs(b)), 0.5);

// ------------------------------------------------------------------ assembly

export interface UpstoxAssembleInput {
  symbol: string;
  companyName: string | null;
  isin: string;
  raw: UpstoxCompanyRaw;
  /** ISO timestamp of the reading. */
  retrievedAt: string;
  runId: string | null;
  /** The company's corporate actions (bonus issues and splits are used). */
  actions: readonly ShareAction[];
  /** The last close as traded (not adjusted), for the EPS basis check against Upstox's own P/E. */
  lastClose?: number | null;
}

export interface UpstoxAssembled {
  bundle: FundamentalsBundle | null;
  basis: StatementBasis;
  layout: CompanyLayout;
  latestPeriod: IsoDate | null;
  /** What the assembly left out or derived (counted in the run's log). */
  notes: string[];
  /** Statement lines that are not mapped to a field, as "statement: line" (names only: for the run's log). */
  unmapped: string[];
  /** Values mapped into statement fields. */
  mappedValues: number;
}

export function assembleUpstoxBundle(input: UpstoxAssembleInput): UpstoxAssembled {
  const { raw, symbol } = input;
  const notes: string[] = [];
  const unmapped = new Set<string>();
  const basis: StatementBasis = raw.basis === "standalone" ? "STANDALONE" : "CONSOLIDATED";
  const profile = rec(raw.profile);
  const sector = typeof profile?.sector === "string" && profile.sector.trim() ? profile.sector.trim() : null;
  const layout = layoutFromSector(sector);
  const lender = LENDERS.has(layout);
  const retrievedDate = istDate(new Date(input.retrievedAt));
  const provenance = (tool: string): Provenance => ({ source: "UPSTOX_API", tool, retrievedAt: input.retrievedAt, exchangeTimestamp: null, ingestionRunId: input.runId });
  let mappedValues = 0;

  // ---- fiscal years from the full statements ----
  const years = new Map<IsoDate, Period>();
  const year = (end: IsoDate): Period => {
    let p = years.get(end);
    if (!p) years.set(end, (p = { values: emptyStatementValues(), reported: {} }));
    return p;
  };
  /** Each full-statement line by its normalised name: period end -> value in crore (per-share lines unscaled). */
  const lines = new Map<string, Map<IsoDate, number | null>>();
  const readStatement = (kind: Statement, data: unknown) => {
    const d = rec(data);
    const full = arr(d?.full_statement);
    if (!full.length) return;
    const factor = croreFactor(d?.units_in);
    if (factor == null) {
      notes.push(`${kind} statement: unit "${String(d?.units_in ?? "")}" not known, statement left out`);
      return;
    }
    for (const line of full) {
      const l = rec(line);
      const name = typeof l?.particular === "string" ? l.particular.trim() : "";
      if (!name) continue;
      const key = norm(name);
      const rule = LINES[kind][key];
      const handled = rule || (kind === "balance" && key === EQUITY_LINE) || (kind === "cash" && CLOSING_CASH.has(key));
      const perShare = rule?.perShare ?? /\beps\b|per share/.test(key);
      const byEnd = new Map<IsoDate, number | null>();
      for (const point of arr(l?.history)) {
        const p = rec(point);
        const end = upstoxPeriodEnd(p?.period);
        if (!end) continue;
        const n = upstoxNumber(p?.value);
        byEnd.set(end, n == null ? null : perShare ? n : Math.round(n * factor * 1e4) / 1e4);
      }
      lines.set(`${kind}:${key}`, byEnd);
      const useRule = rule && !(rule.industrialOnly && lender);
      if (!handled || (rule && !useRule)) unmapped.add(`${kind}: ${name}`);
      for (const [end, v] of byEnd) {
        const p = year(end);
        if (useRule && p.values[rule.field] == null && v != null) {
          p.values[rule.field] = v;
          mappedValues++;
        } else if (!useRule) {
          p.reported[name] = v;
        }
      }
    }
  };
  readStatement("income", raw.incomeYearly);
  readStatement("balance", raw.balance);
  readStatement("cash", raw.cash);

  // Equity: Upstox's "Equity Capital" is the equity total when it equals assets less all liabilities.
  const equityLine = lines.get(`balance:${EQUITY_LINE}`);
  for (const [end, p] of years) {
    const v = p.values;
    const derived = v.totalAssets != null && v.currentLiabilities != null && v.nonCurrentLiabilities != null ? v.totalAssets - v.currentLiabilities - v.nonCurrentLiabilities : null;
    const line = equityLine?.get(end) ?? null;
    if (line != null) p.reported["Equity Capital"] = line;
    if (v.totalEquity != null || (v.equityCapital != null && v.reserves != null)) continue;
    if (line != null && (derived == null || close(line, derived))) {
      v.totalEquity = line;
      mappedValues++;
    } else if (derived != null) {
      v.totalEquity = Math.round(derived * 1e4) / 1e4;
      mappedValues++;
      if (line != null) {
        if (v.equityCapital == null && line < derived) v.equityCapital = line;
        notes.push(`${fiscalYearLabel(end)} equity: total assets less liabilities used ("Equity Capital" does not add up)`);
      }
    }
    // The cash flow's closing cash stands in when the balance sheet gives none.
    if (v.cash == null) {
      for (const k of CLOSING_CASH) {
        const c = lines.get(`cash:${k}`)?.get(end);
        if (c != null) {
          v.cash = c;
          mappedValues++;
          break;
        }
      }
    }
  }

  let fy = [...years].sort(([a], [b]) => a.localeCompare(b)).filter(([, p]) => STATEMENT_HAS_VALUES(p.values));
  fy = fy.slice(-BUNDLE_YEARS);
  restateEps(fy, input, retrievedDate, notes);

  const annualPeriods: StatementPeriod[] = fy.map(([end, p]) => ({ label: fiscalYearLabel(end), kind: "FY", periodEnd: end, values: p.values, reported: p.reported }));
  const annual: CompanyStatements | null = annualPeriods.length
    ? {
        symbol, companyName: input.companyName, sourceKey: input.isin, layout, basis, frequency: "ANNUAL", periods: annualPeriods,
        provenance: provenance(`GET /v2/fundamentals/{isin}/income-statement, balance-sheet, cash-flow (${raw.basis}, yearly, full statements)`),
      }
    : null;

  // ---- quarters from the quarterly summary, where the yearly summary matches the full statement ----
  const quarterly = buildQuarters(input, layout, basis, lines, notes, provenance);

  // ---- shareholding ----
  const shareholding = buildShareholding(input, notes, provenance);

  // ---- snapshot ----
  const metrics: Record<string, number | string | null> = {};
  for (const r of arr(raw.ratios)) {
    const x = rec(r);
    const name = typeof x?.name === "string" ? x.name.trim() : "";
    if (!name) continue;
    metrics[`Upstox ${name}`] = upstoxNumber(x?.company_value);
    metrics[`Upstox ${name}, sector`] = upstoxNumber(x?.sector_value);
  }
  if (sector) metrics["Upstox sector"] = sector;
  const snapshot: CompanySnapshot | null = annual || quarterly
    ? {
        symbol, companyName: input.companyName, sector, industry: null,
        sharesOutstanding: null, sharesOneYearBack: null, sharesTwoYearsBack: null, marketCapCr: null, closePrice: null,
        dividendCr: null, pledgedPct: null, lastResultDate: null, nextResultDate: null,
        peMedian3y: null, peMedian5y: null, peMedian10y: null, industryPeMedian: null,
        metrics,
        provenance: provenance("GET /v2/fundamentals/{isin}/key-ratios, profile"),
      }
    : null;

  const latestPeriod = [annualPeriods.at(-1)?.periodEnd, quarterly?.periods.at(-1)?.periodEnd].filter((x): x is IsoDate => !!x).sort().at(-1) ?? null;
  const bundle: FundamentalsBundle | null = annual || quarterly
    ? { symbol, annual, quarterly, snapshot, shareholding, assetQuality: null, peers: null }
    : null;
  return { bundle, basis, layout, latestPeriod, notes, unmapped: [...unmapped].sort(), mappedValues };
}

function STATEMENT_HAS_VALUES(v: StatementValues): boolean {
  return Object.values(v).some((x) => x != null);
}

/** Bonus issues and splits whose ex-date is after `from` and on or before `to`. */
const actionsBetween = (actions: readonly ShareAction[], from: IsoDate, to: IsoDate) => shareCountActions(actions).filter((a) => a.exDate > from && a.exDate <= to);

/** Implied share count (any unit) from PAT and EPS; null when either is too small to tell or their signs differ. */
function impliedShares(v: StatementValues): number | null {
  const { pat, eps } = v;
  if (pat == null || eps == null || Math.abs(eps) < 0.5 || Math.abs(pat) < 1 || Math.sign(pat) !== Math.sign(eps)) return null;
  return pat / eps;
}

/** Puts every year's EPS on the share basis of the retrieval date (see the module comment), or leaves it out. */
function restateEps(fy: Array<[IsoDate, Period]>, input: UpstoxAssembleInput, retrieved: IsoDate, notes: string[]): void {
  const scale = (upTo: number, f: number) => {
    for (let j = 0; j <= upTo; j++) {
      const v = fy[j]![1].values;
      if (v.eps != null) v.eps = Math.round(v.eps * f * 1e4) / 1e4;
    }
  };
  const drop = (upTo: number, why: string) => {
    for (let j = 0; j <= upTo; j++) fy[j]![1].values.eps = null;
    notes.push(why);
  };
  const label = (i: number) => fiscalYearLabel(fy[i]![0]);

  // 1. One basis across the years, newest pair first.
  for (let i = fy.length - 1; i >= 1; i--) {
    const [laterEnd, later] = fy[i]!;
    const [earlierEnd, earlier] = fy[i - 1]!;
    if (earlier.values.eps == null) continue;
    const windowEnd = fy[i + 1] ? addDays(fy[i + 1]![0], 60) : retrieved;
    const acts = actionsBetween(input.actions, earlierEnd, windowEnd);
    const a = impliedShares(earlier.values);
    const b = impliedShares(later.values);
    if (a == null || b == null) {
      if (acts.length) drop(i - 1, `EPS up to ${label(i - 1)} left out: a bonus issue or split cannot be checked against it`);
      continue;
    }
    const r = b / a;
    if (Math.abs(r - 1) <= 0.1) continue;
    const candidates = acts.map((x) => x.adjustmentFactor);
    if (acts.length > 1) candidates.push(acts.reduce((p, x) => p * x.adjustmentFactor, 1));
    const f = candidates.find((c) => Math.abs(r * c - 1) <= 0.1);
    if (f != null) {
      scale(i - 1, f);
      notes.push(`EPS up to ${label(i - 1)} restated for a bonus issue or split before ${label(i)}`);
    } else if (acts.length) {
      drop(i - 1, `EPS up to ${label(i - 1)} left out: its share basis does not match ${label(i)}'s or any recorded action`);
    } else if (r > 1.5 || r < 2 / 3) {
      drop(i - 1, `EPS up to ${label(i - 1)} left out: the implied share count changes ${r.toFixed(2)}x by ${label(i)} with no recorded action`);
    }
    void laterEnd;
  }

  // 2. From the latest year's basis (its results, due 60 days after the year end) to the retrieval date.
  const n = fy.length - 1;
  if (n < 0) return;
  const lastEnd = fy[n]![0];
  const due = addDays(lastEnd, 60);
  const after = perShareBasisFactor(due, retrieved, actionsBetween(input.actions, due, retrieved));
  if (after !== 1) {
    scale(n, after);
    notes.push(`EPS restated to the share basis of ${retrieved} (bonus issue or split after ${label(n)}'s results)`);
  }
  const unclear = actionsBetween(input.actions, lastEnd, due);
  const epsNow = fy[n]![1].values.eps;
  const pe = upstoxNumber(arr(input.raw.ratios).map(rec).find((x) => typeof x?.name === "string" && norm(x.name) === "p e")?.company_value);
  const vendorEps = input.lastClose && pe && pe > 0 ? input.lastClose / pe : null;
  if (unclear.length && epsNow != null) {
    // Between the year end and its results: the statements may or may not count the new shares. Upstox's own P/E decides.
    const f = unclear.reduce((p, x) => p * x.adjustmentFactor, 1);
    const off = (x: number) => (vendorEps != null && x > 0 ? Math.abs(Math.log(x / vendorEps)) : Infinity);
    if (vendorEps == null || epsNow <= 0) drop(n, `EPS left out: a bonus issue or split shortly after ${label(n)} cannot be checked`);
    else if (off(epsNow * f) < off(epsNow) && off(epsNow * f) < Math.log(1.6)) {
      scale(n, f);
      notes.push(`EPS restated for a bonus issue or split shortly after ${label(n)} (checked against Upstox's P/E)`);
    } else if (!(off(epsNow) < Math.log(1.6))) drop(n, `EPS left out: a bonus issue or split shortly after ${label(n)} cannot be checked`);
  }
  // 3. A guard: EPS four times off the EPS implied by Upstox's own P/E means a basis error somewhere.
  const latestEps = fy[n]![1].values.eps;
  if (latestEps != null && latestEps > 0 && vendorEps != null && (latestEps / vendorEps > 4 || latestEps / vendorEps < 0.25)) {
    drop(n, "EPS left out: more than four times off the EPS implied by Upstox's own P/E");
  }
}

function buildQuarters(
  input: UpstoxAssembleInput,
  layout: CompanyLayout,
  basis: StatementBasis,
  lines: Map<string, Map<IsoDate, number | null>>,
  notes: string[],
  provenance: (tool: string) => Provenance,
): CompanyStatements | null {
  const q = rec(input.raw.incomeQuarterly);
  const cats = arr(q?.income_statement);
  if (!cats.length) return null;
  const factor = croreFactor(q?.units_in);
  if (factor == null) {
    notes.push(`quarterly statement: unit "${String(q?.units_in ?? "")}" not known, quarters left out`);
    return null;
  }
  const y = rec(input.raw.incomeYearly);
  const yFactor = croreFactor(y?.units_in);
  const yearlyCat = (name: string): Map<IsoDate, number | null> => {
    const out = new Map<IsoDate, number | null>();
    const c = arr(y?.income_statement).map(rec).find((x) => x?.category === name);
    for (const p of arr(c?.history).map(rec)) {
      const end = upstoxPeriodEnd(p?.period);
      const n = upstoxNumber(p?.value);
      if (end) out.set(end, n == null || yFactor == null ? null : n * yFactor);
    }
    return out;
  };
  /** Whether the yearly summary category equals the full-statement line in the latest year both have. */
  const matches = (category: string, line: string): boolean => {
    const s = yearlyCat(category);
    const f = lines.get(`income:${line}`);
    if (!f) return false;
    const common = [...s.keys()].filter((k) => s.get(k) != null && f.get(k) != null).sort();
    const k = common.at(-1);
    return k != null && close(s.get(k)!, f.get(k)!);
  };
  const map: Record<string, { field: StatementField | null; label: string }> = {
    revenue: matches("revenue", "revenue") ? { field: "revenue", label: "" } : { field: null, label: matches("revenue", "total revenue") ? "Total revenue" : "Revenue (Upstox summary)" },
    operating_profit: matches("operating_profit", "profit before tax") ? { field: "pbt", label: "" } : { field: null, label: "Operating profit (Upstox summary)" },
    net_profit: matches("net_profit", "profit after tax") ? { field: "pat", label: "" } : { field: null, label: "Net profit (Upstox summary)" },
  };
  const periods = new Map<IsoDate, Period>();
  for (const c of cats.map(rec)) {
    const m = typeof c?.category === "string" ? map[c.category] : undefined;
    if (!m) continue;
    for (const p of arr(c?.history).map(rec)) {
      const end = upstoxPeriodEnd(p?.period);
      if (!end) continue;
      const n = upstoxNumber(p?.value);
      const v = n == null ? null : Math.round(n * factor * 1e4) / 1e4;
      let per = periods.get(end);
      if (!per) periods.set(end, (per = { values: emptyStatementValues(), reported: {} }));
      if (m.field) per.values[m.field] = v;
      else per.reported[m.label] = v;
    }
  }
  if (!Object.values(map).some((m) => m.field)) {
    notes.push("quarters left out: no quarterly category matches the annual statement");
    return null;
  }
  const qs = [...periods].sort(([a], [b]) => a.localeCompare(b)).filter(([, p]) => STATEMENT_HAS_VALUES(p.values)).slice(-BUNDLE_QUARTERS);
  if (!qs.length) return null;
  return {
    symbol: input.symbol, companyName: input.companyName, sourceKey: input.isin, layout, basis, frequency: "QUARTERLY",
    periods: qs.map(([end, p]) => ({ label: quarterLabel(end), kind: "Q", periodEnd: end, values: p.values, reported: p.reported })),
    provenance: provenance(`GET /v2/fundamentals/{isin}/income-statement (${input.raw.basis}, quarterly summary)`),
  };
}

function buildShareholding(input: UpstoxAssembleInput, notes: string[], provenance: (tool: string) => Provenance): ShareholdingPattern | null {
  const byEnd = new Map<IsoDate, Record<string, number | null>>();
  for (const c of arr(input.raw.holdings).map(rec)) {
    const cat = typeof c?.category === "string" ? c.category : null;
    if (!cat) continue;
    for (const p of arr(c?.history).map(rec)) {
      const end = upstoxPeriodEnd(p?.period);
      if (!end) continue;
      if (!byEnd.has(end)) byEnd.set(end, {});
      byEnd.get(end)![cat] = upstoxNumber(p?.value);
    }
  }
  if (!byEnd.size) return null;
  const quarters: ShareholdingQuarter[] = [];
  for (const [end, c] of [...byEnd].sort(([a], [b]) => a.localeCompare(b)).slice(-BUNDLE_HOLDING_QUARTERS)) {
    const vals = Object.values(c).filter((x): x is number => x != null);
    const total = vals.reduce((a, b) => a + b, 0);
    // Fractions (all categories adding up to about 1) are turned into percent.
    const k = vals.length && total > 0.9 && total < 1.1 ? 100 : 1;
    const pct = (x: number | null | undefined) => (x == null ? null : Math.round(x * k * 1e4) / 1e4);
    if (vals.some((x) => x * k < 0 || x * k > 100)) {
      notes.push(`shareholding ${quarterLabel(end)} left out: a category outside 0-100%`);
      continue;
    }
    const mf = pct(c.mutual_funds);
    const otherDii = pct(c.other_dii);
    quarters.push({
      label: quarterLabel(end), periodEnd: end,
      promoterPct: pct(c.promoters), fiiPct: pct(c.fii),
      diiPct: mf != null && otherDii != null ? Math.round((mf + otherDii) * 1e4) / 1e4 : null,
      governmentPct: null, publicPct: pct(c.retail_and_other), shareholders: null,
    });
  }
  if (!quarters.length) return null;
  return {
    symbol: input.symbol, quarters,
    // Upstox gives no pledge figures: null means not published, not "none pledged".
    pledge: { nowPct: null, quarterAgoPct: null, yearAgoPct: null },
    provenance: provenance("GET /v2/fundamentals/{isin}/share-holdings"),
  };
}
