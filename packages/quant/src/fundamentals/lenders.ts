import { isNum } from "../series.js";
import { cagrPct, div, growthPct, metric, pctOf, type Metric } from "./metric.js";
import { equityOf, latest, yearsBack, type FundamentalView } from "./view.js";

/**
 * Bank and NBFC metrics. Lenders' cash flows and debt are their business, so the industrial health
 * metrics (debt/equity, cash conversion, FCF, working capital) do not apply and are not computed.
 */
export function lenderMetrics(v: FundamentalView): Metric[] {
  if (v.layout !== "BANK" && v.layout !== "NBFC") return [];
  const last = latest(v);
  if (!last) return [];
  const prev = yearsBack(v, 1);
  const three = yearsBack(v, 3);
  const x = last.v;
  const P = last.label;
  const bank = v.layout === "BANK";
  const equity = equityOf(x);
  const out: Metric[] = [
    metric({
      key: "leverageX", section: "lender", label: "Assets to equity", unit: "x", period: P,
      value: isNum(equity) && equity > 0 ? div(x.totalAssets, equity) : null,
      formula: "total assets ÷ shareholders' equity", reason: "equity not positive or not published",
    }),
  ];
  if (bank) {
    out.push(
      metric({
        key: "advancesGrowthYoy", section: "lender", label: "Loan book growth", unit: "pct",
        period: prev ? `${prev.label}→${P}` : null, value: prev ? growthPct(prev.v.advances, x.advances) : null,
        formula: "advances ÷ last year's advances − 1", reason: "needs two years of advances",
      }),
      metric({
        key: "advancesCagr3y", section: "lender", label: "Loan book CAGR, 3 years", unit: "pct",
        period: three ? `${three.label}→${P}` : null, value: three ? cagrPct(three.v.advances, x.advances, 3) : null,
        formula: "(advances ÷ advances 3 years earlier)^(1/3) − 1", reason: "needs the fiscal year 3 years earlier",
      }),
      metric({
        key: "depositsGrowthYoy", section: "lender", label: "Deposit growth", unit: "pct",
        period: prev ? `${prev.label}→${P}` : null, value: prev ? growthPct(prev.v.deposits, x.deposits) : null,
        formula: "deposits ÷ last year's deposits − 1", reason: "needs two years of deposits",
      }),
      metric({
        key: "creditDepositRatioPct", section: "lender", label: "Credit-deposit ratio", unit: "pct", period: P,
        value: pctOf(x.advances, x.deposits), formula: "advances ÷ deposits",
      }),
    );
  } else {
    out.push(
      metric({
        key: "balanceSheetGrowthYoy", section: "lender", label: "Balance-sheet growth (loan book proxy)", unit: "pct",
        period: prev ? `${prev.label}→${P}` : null, value: prev ? growthPct(prev.v.totalAssets, x.totalAssets) : null,
        formula: "total assets ÷ last year's total assets − 1",
        note: "The source does not separate NBFC loans from other assets, so total assets stand in for the loan book.",
        reason: "needs two years of total assets",
      }),
    );
  }

  const aq = v.assetQuality;
  const q = aq.at(-1) ?? null;
  const yearAgo = q?.periodEnd ? aq.find((a) => a.periodEnd != null && a.periodEnd.slice(5, 7) === q.periodEnd!.slice(5, 7) && Number(a.periodEnd.slice(0, 4)) === Number(q.periodEnd!.slice(0, 4)) - 1) ?? null : null;
  const reported = (key: string, label: string, pick: (a: NonNullable<typeof q>) => number | null) =>
    metric({
      key, section: "lender", label, unit: "pct", period: q?.label ?? null, basis: "reported",
      value: q ? pick(q) : null, formula: "as reported (standalone results)",
      reason: aq.length ? "not published for the latest quarter" : "asset-quality data not available",
    });
  const change = (key: string, label: string, pick: (a: NonNullable<typeof q>) => number | null) => {
    const a = q ? pick(q) : null;
    const b = yearAgo ? pick(yearAgo) : null;
    return metric({
      key, section: "lender", label, unit: "pp", period: q && yearAgo ? `${yearAgo.label}→${q.label}` : null,
      value: isNum(a) && isNum(b) ? a - b : null, formula: "latest quarter − same quarter a year earlier",
      reason: "needs the same quarter a year earlier",
    });
  };
  out.push(
    reported("gnpaPct", "Gross NPA", (a) => a.gnpaPct),
    reported("nnpaPct", "Net NPA", (a) => a.nnpaPct),
    reported("nimPct", "Net interest margin", (a) => a.nimPct),
    reported("casaPct", "CASA ratio", (a) => a.casaPct),
    reported("carPct", "Capital adequacy ratio", (a) => a.carPct),
    change("gnpaChangeYoyPp", "Gross NPA change, 1 year", (a) => a.gnpaPct),
    change("nimChangeYoyPp", "Net interest margin change, 1 year", (a) => a.nimPct),
  );
  return out;
}
