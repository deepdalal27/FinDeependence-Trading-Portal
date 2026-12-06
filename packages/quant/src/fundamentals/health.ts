import type { StatementValues } from "@fd/core";
import { isNum } from "../series.js";
import { div, median, metric, pctOf, stdev, sum, type Metric } from "./metric.js";
import { coreEbit, roce } from "./returns.js";
import { equityOf, lastYears, latest, priorYear, type FundamentalView } from "./view.js";

/** Free cash flow: operating cash flow less capex, plus asset-sale proceeds when the source reports them. */
export function freeCashFlow(x: StatementValues): number | null {
  if (!isNum(x.cfo) || !isNum(x.fixedAssetsPurchased)) return null;
  return x.cfo + x.fixedAssetsPurchased + (isNum(x.fixedAssetsSold) ? x.fixedAssetsSold : 0);
}

/** Cost of goods for working-capital days: material plus manufacturing cost (material alone if that is all there is). */
export const costOfGoods = (x: StatementValues): number | null =>
  isNum(x.materialCost) ? x.materialCost + (isNum(x.manufacturingCost) ? x.manufacturingCost : 0) : null;

export const netDebt = (x: StatementValues): number | null =>
  isNum(x.totalBorrowings) && isNum(x.cash) ? x.totalBorrowings - x.cash : null;

export function workingCapitalDays(x: StatementValues): { receivable: number | null; inventory: number | null; payable: number | null; ccc: number | null } {
  const cogs = costOfGoods(x);
  const receivable = isNum(x.revenue) && x.revenue > 0 && isNum(x.receivables) ? (x.receivables / x.revenue) * 365 : null;
  const inventory = isNum(cogs) && cogs > 0 && isNum(x.inventories) ? (x.inventories / cogs) * 365 : null;
  const payable = isNum(cogs) && cogs > 0 && isNum(x.tradePayables) ? (x.tradePayables / cogs) * 365 : null;
  const ccc = receivable != null && inventory != null && payable != null ? receivable + inventory - payable : null;
  return { receivable, inventory, payable, ccc };
}

/** Leverage, liquidity, cash generation and working capital. Not applicable to lenders and insurers. */
export function healthMetrics(v: FundamentalView): Metric[] {
  const last = latest(v);
  if (!last || v.layout !== "INDUSTRIAL") return [];
  const x = last.v;
  const P = last.label;
  const equity = equityOf(x);
  const nd = netDebt(x);
  const out: Metric[] = [
    metric({
      key: "debtToEquity", section: "health", label: "Debt to equity", unit: "x", period: P,
      value: isNum(equity) && equity > 0 ? div(x.totalBorrowings, equity) : null,
      formula: "borrowings incl. lease liabilities ÷ shareholders' equity",
      reason: isNum(equity) && equity <= 0 ? "equity is negative" : "inputs not published",
    }),
    metric({
      key: "netDebtCr", section: "health", label: "Net debt (negative = net cash)", unit: "inr_cr", period: P,
      value: nd, formula: "borrowings incl. lease liabilities − cash and equivalents",
      note: "Liquid investments held outside 'cash equivalents' are not netted off.",
    }),
    metric({
      key: "netDebtToEbitda", section: "health", label: "Net debt to EBITDA", unit: "x", period: P,
      value: isNum(x.operatingProfit) && x.operatingProfit > 0 ? div(nd, x.operatingProfit) : null,
      formula: "net debt ÷ EBITDA", reason: "EBITDA not positive",
    }),
    metric({
      key: "interestCoverage", section: "health", label: "Interest coverage", unit: "x", period: P,
      value: isNum(x.interest) && x.interest > 0 ? div(coreEbit(x), x.interest) : null,
      formula: "(PBT − exceptional items + finance cost) ÷ finance cost",
      reason: isNum(x.interest) && x.interest === 0 ? "no finance cost" : "inputs not published",
    }),
    metric({
      key: "currentRatio", section: "health", label: "Current ratio", unit: "x", period: P,
      value: div(x.currentAssets, x.currentLiabilities), formula: "current assets ÷ current liabilities",
    }),
    metric({ key: "cfoCr", section: "health", label: "Operating cash flow", unit: "inr_cr", period: P, value: x.cfo, basis: "reported", formula: "as reported" }),
    metric({
      key: "fcfCr", section: "health", label: "Free cash flow", unit: "inr_cr", period: P, value: freeCashFlow(x),
      formula: "operating cash flow − capex + asset sales",
    }),
    metric({
      key: "cfoToEbitdaPct", section: "health", label: "Cash conversion of EBITDA", unit: "pct", period: P,
      value: isNum(x.operatingProfit) && x.operatingProfit > 0 ? pctOf(x.cfo, x.operatingProfit) : null,
      formula: "operating cash flow ÷ EBITDA", reason: "EBITDA not positive",
    }),
    metric({
      key: "capexToRevenuePct", section: "health", label: "Capex to revenue", unit: "pct", period: P,
      value: isNum(x.fixedAssetsPurchased) && isNum(x.revenue) && x.revenue > 0 ? (-x.fixedAssetsPurchased / x.revenue) * 100 : null,
      formula: "capex ÷ revenue",
    }),
  ];

  const three = lastYears(v, 3);
  const cfo3 = sum(three.map((y) => y.v.cfo));
  const pat3 = sum(three.map((y) => y.v.pat));
  out.push(
    metric({
      key: "cfoToPat3yPct", section: "health", label: "Operating cash flow to PAT, 3 years", unit: "pct",
      period: three.length === 3 ? `${three[0]!.label}→${three[2]!.label}` : null,
      value: three.length === 3 && isNum(pat3) && pat3 > 0 ? pctOf(cfo3, pat3) : null,
      formula: "sum of operating cash flow ÷ sum of PAT over 3 fiscal years",
      reason: three.length < 3 ? "needs 3 fiscal years" : "cumulative PAT not positive",
    }),
  );

  const d = workingCapitalDays(x);
  const prev = priorYear(v, last);
  const dp = prev ? workingCapitalDays(prev.v) : null;
  const days = (key: string, label: string, value: number | null, before: number | null | undefined, formula: string) =>
    metric({ key, section: "efficiency", label, unit: "days", period: P, value, formula, note: before != null && value != null ? `${prev!.label}: ${before.toFixed(0)} days` : null, reason: "inputs not published" });
  out.push(
    days("receivableDays", "Receivable days", d.receivable, dp?.receivable, "trade receivables ÷ revenue × 365 (closing balance)"),
    days("inventoryDays", "Inventory days", d.inventory, dp?.inventory, "inventories ÷ cost of goods × 365 (closing balance)"),
    days("payableDays", "Payable days", d.payable, dp?.payable, "trade payables ÷ cost of goods × 365 (closing balance)"),
    days("cashConversionCycleDays", "Cash conversion cycle", d.ccc, dp?.ccc, "receivable days + inventory days − payable days"),
  );
  return out;
}

/** Quantitative proxies for business quality over the last five fiscal years. */
export function qualityMetrics(v: FundamentalView): Metric[] {
  if (v.layout !== "INDUSTRIAL") return [];
  const five = lastYears(v, 5);
  const span = five.length ? `${five[0]!.label}→${five.at(-1)!.label}` : null;
  const roces = five.map((y) => roce(y, priorYear(v, y))).filter(isNum);
  const margins = five
    .map((y) => (isNum(y.v.operatingProfit) && isNum(y.v.revenue) && y.v.revenue > 0 ? (y.v.operatingProfit / y.v.revenue) * 100 : null))
    .filter(isNum);
  const full = five.length === 5;
  const cfo = sum(five.map((y) => y.v.cfo));
  const pat = sum(five.map((y) => y.v.pat));
  const capex = sum(five.map((y) => (isNum(y.v.fixedAssetsPurchased) ? -y.v.fixedAssetsPurchased : null)));
  const ten = lastYears(v, 11);
  let down = 0;
  let seen = 0;
  for (let i = 1; i < ten.length; i++) {
    const a = ten[i - 1]!.v.revenue;
    const b = ten[i]!.v.revenue;
    if (!isNum(a) || !isNum(b)) continue;
    seen++;
    if (b < a) down++;
  }
  const fiveYears = (n: number) => (full && n === 5 ? undefined : "needs 5 fiscal years with the inputs");
  return [
    metric({ key: "roceMedian5y", section: "quality", label: "ROCE, 5-year median", unit: "pct", period: span, value: roces.length === 5 ? median(roces) : null, formula: "median of yearly ROCE", reason: fiveYears(roces.length) }),
    metric({ key: "roceMin5y", section: "quality", label: "ROCE, 5-year low", unit: "pct", period: span, value: roces.length === 5 ? Math.min(...roces) : null, formula: "lowest yearly ROCE", reason: fiveYears(roces.length) }),
    metric({ key: "ebitdaMarginMedian5y", section: "quality", label: "EBITDA margin, 5-year median", unit: "pct", period: span, value: margins.length === 5 ? median(margins) : null, formula: "median of yearly EBITDA margin", reason: fiveYears(margins.length) }),
    metric({ key: "ebitdaMarginStdev5y", section: "quality", label: "EBITDA margin variability, 5 years", unit: "pp", period: span, value: margins.length === 5 ? stdev(margins) : null, formula: "standard deviation of yearly EBITDA margin (lower = steadier)", reason: fiveYears(margins.length) }),
    metric({ key: "cashConversion5yPct", section: "quality", label: "Operating cash flow to PAT, 5 years", unit: "pct", period: span, value: full && isNum(pat) && pat > 0 ? pctOf(cfo, pat) : null, formula: "sum of operating cash flow ÷ sum of PAT", reason: full ? "cumulative PAT not positive" : "needs 5 fiscal years" }),
    metric({ key: "reinvestmentRate5yPct", section: "quality", label: "Capex to operating cash flow, 5 years", unit: "pct", period: span, value: full && isNum(cfo) && cfo > 0 ? pctOf(capex, cfo) : null, formula: "sum of capex ÷ sum of operating cash flow", reason: full ? "cumulative operating cash flow not positive" : "needs 5 fiscal years" }),
    metric({
      key: "revenueDownYears", section: "quality", label: "Years of falling revenue", unit: "count",
      period: ten.length > 1 ? `${ten[0]!.label}→${ten.at(-1)!.label}` : null, value: seen >= 5 ? down : null,
      formula: "count of fiscal years with revenue below the year before (cyclicality proxy)",
      note: seen >= 5 ? `out of ${seen} years` : null, reason: "needs at least 6 fiscal years of revenue",
    }),
  ];
}

