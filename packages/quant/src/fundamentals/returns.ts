import type { StatementValues } from "@fd/core";
import { isNum } from "../series.js";
import { crore, clamp, div, metric, pctOf, type Metric } from "./metric.js";
import { equityOf, latest, priorYear, type FiscalPeriod, type FundamentalView } from "./view.js";

/** Opening-and-closing average of a balance, falling back to the closing balance when the prior year is absent. */
export function averageBalance(
  cur: FiscalPeriod,
  prev: FiscalPeriod | null,
  pick: (v: StatementValues) => number | null,
): { value: number | null; averaged: boolean } {
  const c = pick(cur.v);
  const p = prev ? pick(prev.v) : null;
  if (isNum(c) && isNum(p)) return { value: (c + p) / 2, averaged: true };
  return { value: c, averaged: false };
}

export const capitalEmployed = (x: StatementValues): number | null => {
  const e = equityOf(x);
  return isNum(e) && isNum(x.totalBorrowings) ? e + x.totalBorrowings : null;
};

export const investedCapital = (x: StatementValues): number | null => {
  const ce = capitalEmployed(x);
  return isNum(ce) && isNum(x.cash) ? ce - x.cash : null;
};

/** Effective tax rate, bounded to 0–40%; 0 when there is no taxable profit. */
export function taxRate(x: StatementValues): number | null {
  if (!isNum(x.pbt) || !isNum(x.tax)) return null;
  return x.pbt > 0 ? clamp(x.tax / x.pbt, 0, 0.4) : 0;
}

/** EBIT excluding exceptional items: PBT − exceptional items + finance cost. */
export function coreEbit(x: StatementValues): number | null {
  if (!isNum(x.pbt) || !isNum(x.interest)) return null;
  return x.pbt - (isNum(x.exceptionalItems) ? x.exceptionalItems : 0) + x.interest;
}

/** Exceptional items when they are at least `share` of PBT (null otherwise). */
export function materialExceptional(x: StatementValues, share = 0.1): number | null {
  const e = x.exceptionalItems;
  return isNum(e) && e !== 0 && isNum(x.pbt) && x.pbt !== 0 && Math.abs(e) >= share * Math.abs(x.pbt) ? e : null;
}

/** Return on capital employed: core EBIT ÷ (equity + borrowings incl. leases). */
export function roce(cur: FiscalPeriod, prev: FiscalPeriod | null, basis: "average" | "closing" = "average"): number | null {
  const ebit = coreEbit(cur.v);
  const ce = basis === "average" ? averageBalance(cur, prev, capitalEmployed).value : capitalEmployed(cur.v);
  return isNum(ce) && ce > 0 ? pctOf(ebit, ce) : null;
}

/** Return on equity: PAT ÷ shareholders' equity. Not meaningful when equity is not positive. */
export function roe(cur: FiscalPeriod, prev: FiscalPeriod | null, basis: "average" | "closing" = "average"): number | null {
  const e = basis === "average" ? averageBalance(cur, prev, equityOf).value : equityOf(cur.v);
  return isNum(e) && e > 0 ? pctOf(cur.v.pat, e) : null;
}

const averagedNote = (averaged: boolean) => (averaged ? null : "closing balance used: prior year not available");

export function profitabilityMetrics(v: FundamentalView): Metric[] {
  const last = latest(v);
  if (!last) return [];
  const prev = priorYear(v, last);
  const x = last.v;
  const lender = v.layout === "BANK" || v.layout === "NBFC";
  const industrial = v.layout === "INDUSTRIAL";
  const out: Metric[] = [];
  const P = last.label;

  if (industrial) {
    const cogs = isNum(x.materialCost) && isNum(x.manufacturingCost) ? x.materialCost + x.manufacturingCost : null;
    out.push(
      metric({
        key: "grossMarginPct", section: "profitability", label: "Gross margin", unit: "pct", period: P,
        value: isNum(cogs) && isNum(x.revenue) && x.revenue > 0 ? ((x.revenue - cogs) / x.revenue) * 100 : null,
        formula: "(revenue − material cost − manufacturing cost) ÷ revenue",
        reason: "material or manufacturing cost not published",
      }),
      metric({
        key: "ebitdaMarginPct", section: "profitability", label: "EBITDA margin", unit: "pct", period: P,
        value: isNum(x.revenue) && x.revenue > 0 ? pctOf(x.operatingProfit, x.revenue) : null,
        formula: "operating profit before other income, depreciation, interest and tax ÷ revenue",
      }),
      metric({
        key: "ebitMarginPct", section: "profitability", label: "EBIT margin (operating)", unit: "pct", period: P,
        value: isNum(x.revenue) && x.revenue > 0 && isNum(x.operatingProfit) && isNum(x.depreciation) ? ((x.operatingProfit - x.depreciation) / x.revenue) * 100 : null,
        formula: "(EBITDA − depreciation) ÷ revenue; excludes other income",
      }),
    );
    if (v.ttm && v.ttm.source !== "fiscal-year") {
      const t = v.ttm.v;
      out.push(
        metric({
          key: "ebitdaMarginTtmPct", section: "profitability", label: "EBITDA margin, trailing 12 months", unit: "pct", period: v.ttm.label,
          value: isNum(t.revenue) && t.revenue > 0 ? pctOf(t.operatingProfit, t.revenue) : null,
          formula: "TTM EBITDA ÷ TTM revenue",
        }),
      );
    }
  }
  const exc = materialExceptional(x);
  const oneOff = exc != null ? `PAT includes exceptional items of ${crore(exc)}` : null;
  out.push(
    metric({
      key: "patMarginPct", section: "profitability", label: "Net profit margin", unit: "pct", period: P,
      value: isNum(x.revenue) && x.revenue > 0 ? pctOf(x.pat, x.revenue) : null,
      formula: "PAT ÷ revenue (total income for lenders)", note: oneOff,
    }),
    metric({
      key: "effectiveTaxRatePct", section: "profitability", label: "Effective tax rate", unit: "pct", period: P,
      value: isNum(x.pbt) && x.pbt > 0 ? pctOf(x.tax, x.pbt) : null,
      formula: "tax ÷ PBT",
      reason: "no positive PBT",
    }),
  );

  const eq = averageBalance(last, prev, equityOf);
  out.push(
    metric({
      key: "roePct", section: "profitability", label: "Return on equity", unit: "pct", period: P,
      value: roe(last, prev),
      formula: "PAT ÷ average shareholders' equity (equity capital + reserves, or the total equity the source reports)",
      reason: isNum(eq.value) && eq.value <= 0 ? "equity is negative: ROE is not meaningful" : "equity or PAT not published",
      note: [averagedNote(eq.averaged), oneOff].filter(Boolean).join("; ") || null,
    }),
  );
  const assets = averageBalance(last, prev, (y) => y.totalAssets);
  out.push(
    metric({
      key: "roaPct", section: "profitability", label: "Return on assets", unit: "pct", period: P,
      value: isNum(assets.value) && assets.value > 0 ? pctOf(x.pat, assets.value) : null,
      formula: "PAT ÷ average total assets",
      note: [averagedNote(assets.averaged), oneOff].filter(Boolean).join("; ") || null,
    }),
  );

  if (industrial) {
    const ce = averageBalance(last, prev, capitalEmployed);
    out.push(
      metric({
        key: "rocePct", section: "profitability", label: "Return on capital employed", unit: "pct", period: P,
        value: roce(last, prev),
        formula: "(PBT − exceptional items + finance cost) ÷ average (equity + borrowings incl. lease liabilities)",
        reason: isNum(ce.value) && ce.value <= 0 ? "capital employed is negative" : "inputs not published",
        note: [averagedNote(ce.averaged), isNum(x.exceptionalItems) && x.exceptionalItems !== 0 ? `excludes exceptional items of ${crore(x.exceptionalItems)}` : null].filter(Boolean).join("; ") || null,
      }),
    );
    const ic = averageBalance(last, prev, investedCapital);
    const t = taxRate(x);
    const nopat = isNum(x.operatingProfit) && isNum(x.depreciation) && t != null ? (x.operatingProfit - x.depreciation) * (1 - t) : null;
    out.push(
      metric({
        key: "roicPct", section: "profitability", label: "Return on invested capital", unit: "pct", period: P,
        value: isNum(ic.value) && ic.value > 0 ? pctOf(nopat, ic.value) : null,
        formula: "operating EBIT × (1 − effective tax rate) ÷ average (equity + borrowings − cash)",
        reason: isNum(ic.value) && ic.value <= 0 ? "invested capital is negative (net cash exceeds equity plus debt)" : "inputs not published",
        note: "Treasury investments are not separable from other assets in the source, so they count as invested capital (understates ROIC for cash-rich companies).",
      }),
    );
    out.push(
      metric({
        key: "assetTurnover", section: "efficiency", label: "Asset turnover", unit: "x", period: P,
        value: isNum(assets.value) && assets.value > 0 ? div(x.revenue, assets.value) : null,
        formula: "revenue ÷ average total assets",
      }),
    );
  }
  if (lender) {
    out.push(
      metric({
        key: "costOfFundsProxyPct", section: "lender", label: "Interest expended to revenue", unit: "pct", period: P,
        value: isNum(x.revenue) && x.revenue > 0 ? pctOf(x.interestExpended, x.revenue) : null,
        formula: "interest expended ÷ revenue",
        note: v.basis === "CONSOLIDATED" ? "Consolidated revenue can include insurance and other subsidiaries." : null,
      }),
    );
  }
  return out;
}
