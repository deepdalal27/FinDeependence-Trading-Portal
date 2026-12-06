import type { StatementField } from "@fd/core";
import { isNum } from "../series.js";
import { cagrPct, growthPct, metric, type Metric } from "./metric.js";
import { latest, yearsBack, type FundamentalView } from "./view.js";

const LINES: Array<{ field: StatementField; key: string; name: string; financials: boolean }> = [
  { field: "revenue", key: "revenue", name: "Revenue", financials: true },
  { field: "operatingProfit", key: "ebitda", name: "EBITDA", financials: false },
  { field: "pat", key: "pat", name: "PAT", financials: true },
  { field: "eps", key: "eps", name: "EPS", financials: true },
];

/**
 * Growth from annual results (fiscal year to fiscal year, never mixing in TTM), trailing growth from
 * quarters, and the latest quarter against the same quarter a year earlier.
 */
export function growthMetrics(v: FundamentalView): Metric[] {
  const out: Metric[] = [];
  const last = latest(v);
  // EBITDA means nothing for lenders and insurers; they get revenue (total income), PAT and EPS growth.
  const financial = v.layout !== "INDUSTRIAL";

  for (const { field, key, name, financials } of LINES) {
    if (financial && !financials) continue;
    for (const n of [3, 5, 10]) {
      if (n === 10 && key !== "revenue" && key !== "pat") continue;
      const start = yearsBack(v, n);
      const s = start?.v[field];
      const e = last?.v[field];
      out.push(
        metric({
          key: `${key}Cagr${n}y`,
          section: "growth",
          label: `${name} CAGR, ${n} years`,
          value: start && last ? cagrPct(s, e, n) : null,
          unit: "pct",
          period: start && last ? `${start.label}→${last.label}` : null,
          formula: `(${name} ${last?.label ?? "latest FY"} ÷ ${name} ${n} years earlier)^(1/${n}) − 1`,
          reason: !last || !start ? `needs the fiscal year ${n} years before the latest` : !isNum(s) || !isNum(e) ? `${name} not published for both years` : `${name} not positive at both ends, so growth is not meaningful`,
        }),
      );
    }
    const prev = yearsBack(v, 1);
    out.push(
      metric({
        key: `${key}GrowthYoy`,
        section: "growth",
        label: `${name} growth, latest fiscal year`,
        value: last && prev ? growthPct(prev.v[field], last.v[field]) : null,
        unit: "pct",
        period: last && prev ? `${prev.label}→${last.label}` : null,
        formula: `${name} this year ÷ ${name} last year − 1`,
        reason: !last || !prev ? "needs two consecutive fiscal years" : "previous year not positive",
      }),
    );
  }

  // Trailing twelve months against the twelve months before, from quarterly results.
  const ttm = v.ttm?.source === "quarters" ? v.ttm : null;
  for (const { field, key, name, financials } of LINES) {
    if (financial && !financials) continue;
    out.push(
      metric({
        key: `${key}GrowthTtm`,
        section: "growth",
        label: `${name} growth, trailing 12 months`,
        value: ttm && v.ttmYearAgo ? growthPct(v.ttmYearAgo[field], ttm.v[field]) : null,
        unit: "pct",
        period: ttm?.label ?? null,
        formula: `sum of last 4 quarters ÷ sum of the 4 quarters before − 1`,
        reason: !ttm || !v.ttmYearAgo ? "needs 8 consecutive quarters" : "year-ago value not positive",
      }),
    );
  }

  const q = v.quarters.at(-1) ?? null;
  const qYearAgo = q ? v.quarters.find((x) => x.periodEnd.slice(0, 4) === String(Number(q.periodEnd.slice(0, 4)) - 1) && x.periodEnd.slice(5, 7) === q.periodEnd.slice(5, 7)) ?? null : null;
  const qPrev = v.quarters.at(-2) ?? null;
  for (const { field, key, name, financials } of LINES) {
    if (financial && !financials) continue;
    out.push(
      metric({
        key: `${key}GrowthQuarterYoy`,
        section: "growth",
        label: `${name} growth, latest quarter vs a year ago`,
        value: q && qYearAgo ? growthPct(qYearAgo.v[field], q.v[field]) : null,
        unit: "pct",
        period: q && qYearAgo ? `${qYearAgo.label}→${q.label}` : null,
        formula: `${name} latest quarter ÷ same quarter last year − 1`,
        reason: !q || !qYearAgo ? "needs the same quarter a year earlier" : "year-ago quarter not positive",
      }),
    );
  }
  out.push(
    metric({
      key: "revenueGrowthQoq",
      section: "growth",
      label: "Revenue growth, latest quarter vs previous quarter",
      value: q && qPrev ? growthPct(qPrev.v.revenue, q.v.revenue) : null,
      unit: "pct",
      period: q && qPrev ? `${qPrev.label}→${q.label}` : null,
      formula: "Revenue latest quarter ÷ previous quarter − 1",
      note: "Many businesses are seasonal; compare with the year-ago quarter before reading this.",
      reason: "needs two quarters",
    }),
  );
  if (!financial) {
    const opm = (x: typeof q) => (x && isNum(x.v.operatingProfit) && isNum(x.v.revenue) && x.v.revenue > 0 ? (x.v.operatingProfit / x.v.revenue) * 100 : null);
    const a = opm(q);
    const b = opm(qYearAgo);
    out.push(
      metric({
        key: "ebitdaMarginChangeQuarterYoy",
        section: "growth",
        label: "EBITDA margin change, latest quarter vs a year ago",
        value: a != null && b != null ? a - b : null,
        unit: "pp",
        period: q && qYearAgo ? `${qYearAgo.label}→${q.label}` : null,
        formula: "EBITDA margin latest quarter − EBITDA margin same quarter last year",
        reason: "needs both quarters with revenue and EBITDA",
      }),
    );
  }

  const recent = v.years.slice(-6);
  let up = 0;
  let seen = 0;
  for (let i = 1; i < recent.length; i++) {
    const g = growthPct(recent[i - 1]!.v.revenue, recent[i]!.v.revenue);
    if (g == null) continue;
    seen++;
    if (g > 0) up++;
  }
  out.push(
    metric({
      key: "revenueUpYears5y",
      section: "growth",
      label: "Years of revenue growth, last 5",
      value: seen === 5 ? up : null,
      unit: "count",
      period: recent.length === 6 ? `${recent[0]!.label}→${recent.at(-1)!.label}` : null,
      formula: "count of fiscal years with revenue above the year before",
      reason: "needs 6 fiscal years of revenue",
    }),
  );
  return out;
}
