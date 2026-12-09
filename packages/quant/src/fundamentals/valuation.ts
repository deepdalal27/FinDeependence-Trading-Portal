import type { IsoDate } from "@fd/core";
import { istDate, resultsDeadline } from "@fd/core";
import { freeCashFlow, netDebt } from "./health.js";
import { isNum } from "../series.js";
import { crore, clamp, div, median, metric, pctOf, type Metric } from "./metric.js";
import { perShareBasisFactor, type ShareAction } from "./ownership.js";
import { equityOf, latest, type FundamentalView } from "./view.js";

export interface ReferencePrice {
  /** Unadjusted closing price as traded on `date`. */
  close: number;
  date: IsoDate;
}

/** A close adjusted to the latest share basis (as the adjust-on-read series in @fd/data gives it). */
export interface ClosePoint {
  date: IsoDate;
  close: number;
}

export interface ValuationContext {
  price: ReferencePrice;
  /** Shares on the price date's basis (null when the share count is unknown). */
  shares: number | null;
  marketCapCr: number | null;
  enterpriseValueCr: number | null;
  /** Multiplier from the statements' per-share basis to the price date's basis. */
  epsBasisFactor: number;
}

/** Exceptional items are material when they are at least this share of PBT. */
export const MATERIAL_EXCEPTIONAL_SHARE = 0.1;

export function valuationContext(v: FundamentalView, statementsDate: IsoDate | null, price: ReferencePrice, actions: readonly ShareAction[]): ValuationContext {
  const s = v.snapshot;
  const shareFactor = v.snapshotDate ? perShareBasisFactor(v.snapshotDate, price.date, actions) : 1;
  const shares = s && isNum(s.sharesOutstanding) ? s.sharesOutstanding / shareFactor : null;
  const marketCapCr = shares != null ? (price.close * shares) / 1e7 : null;
  const last = latest(v);
  const nd = last ? netDebt(last.v) : null;
  const industrial = v.layout === "INDUSTRIAL";
  return {
    price,
    shares,
    marketCapCr,
    enterpriseValueCr: industrial && marketCapCr != null && nd != null ? marketCapCr + nd : null,
    epsBasisFactor: statementsDate ? perShareBasisFactor(statementsDate, price.date, actions) : 1,
  };
}

/** Core (pre-exceptional) EPS of a fiscal year: removes exceptional items net of the year's tax rate. */
export function coreEps(x: { pat: number | null; pbt: number | null; tax: number | null; eps: number | null; exceptionalItems: number | null }): number | null {
  if (!isNum(x.eps) || !isNum(x.pat) || x.pat === 0) return null;
  if (!isNum(x.exceptionalItems) || x.exceptionalItems === 0) return x.eps;
  const t = isNum(x.pbt) && isNum(x.tax) && x.pbt > 0 ? clamp(x.tax / x.pbt, 0, 0.4) : 0;
  const corePat = x.pat - x.exceptionalItems * (1 - t);
  return (x.eps * corePat) / x.pat;
}

export function valuationMetrics(v: FundamentalView, ctx: ValuationContext, epsCagr3yPct: number | null): Metric[] {
  const last = latest(v);
  const ttm = v.ttm;
  const S = "valuation" as const;
  const P = ctx.price.date;
  const close = ctx.price.close;
  const industrial = v.layout === "INDUSTRIAL";
  const mcap = ctx.marketCapCr;
  const out: Metric[] = [];

  out.push(metric({ key: "marketCapCr", section: S, label: "Market capitalisation", unit: "inr_cr", period: P, value: mcap, formula: "price × shares outstanding", reason: "share count not available" }));

  // Quarterly results that carry no EPS (Upstox's give revenue and profit only): the latest fiscal year's EPS stands in.
  const yearEps = ttm && !isNum(ttm.v.eps) && last && isNum(last.v.eps) ? last : null;
  const epsOf = yearEps ?? ttm;
  const ttmEps = yearEps ? yearEps.v.eps! * ctx.epsBasisFactor : ttm && isNum(ttm.v.eps) ? ttm.v.eps * ctx.epsBasisFactor : null;
  const lastExc = last?.v.exceptionalItems;
  const material = last && isNum(lastExc) && isNum(last.v.pbt) && last.v.pbt !== 0 && Math.abs(lastExc) >= MATERIAL_EXCEPTIONAL_SHARE * Math.abs(last.v.pbt);
  const pe = isNum(ttmEps) && ttmEps > 0 ? close / ttmEps : null;
  out.push(
    metric({
      key: "pe", section: S, label: "Price to earnings", unit: "x", period: epsOf ? `${P}, EPS ${epsOf.label}` : P, value: pe,
      formula: "price ÷ trailing 12-month EPS",
      reason: !ttm ? "no earnings data" : isNum(ttmEps) ? "trailing earnings not positive" : "EPS not published",
      note: [
        ttm?.source === "fiscal-year" ? "latest fiscal-year EPS used: quarterly results not available" : null,
        yearEps ? "latest fiscal-year EPS used: the quarterly results carry no EPS" : null,
        material ? `${last!.label} profit includes exceptional items of ${crore(lastExc!)}; see core P/E` : null,
      ].filter(Boolean).join("; ") || null,
    }),
  );
  const core = last ? coreEps(last.v) : null;
  const coreAdj = isNum(core) ? core * ctx.epsBasisFactor : null;
  out.push(
    metric({
      key: "peCore", section: S, label: "Price to core earnings (latest fiscal year)", unit: "x", period: last ? `${P}, EPS ${last.label}` : P,
      value: isNum(coreAdj) && coreAdj > 0 ? close / coreAdj : null,
      formula: "price ÷ EPS excluding exceptional items net of tax",
      reason: !last ? "no fiscal-year results" : isNum(coreAdj) ? "core earnings not positive" : "EPS not published",
      note: last && !(isNum(last.v.exceptionalItems) && last.v.exceptionalItems !== 0) ? "no exceptional items reported: this is P/E on the latest fiscal year's EPS" : null,
    }),
  );
  const equity = last ? equityOf(last.v) : null;
  out.push(
    metric({
      key: "pb", section: S, label: "Price to book", unit: "x", period: last ? `${P}, book ${last.label}` : P,
      value: isNum(mcap) && isNum(equity) && equity > 0 ? mcap / equity : null,
      formula: "market capitalisation ÷ shareholders' equity",
      reason: isNum(equity) && equity <= 0 ? "book value is negative" : "share count or equity not available",
    }),
    metric({
      key: "peg", section: S, label: "PEG (historical growth)", unit: "x", period: P,
      value: isNum(pe) && isNum(epsCagr3yPct) && epsCagr3yPct > 0 ? pe / epsCagr3yPct : null,
      formula: "P/E ÷ 3-year EPS CAGR (%)", note: "Uses past growth, not a forecast.",
      reason: isNum(pe) ? "3-year EPS growth not positive or not available" : "P/E not available",
    }),
    metric({ key: "earningsYieldPct", section: S, label: "Earnings yield", unit: "pct", period: P, value: isNum(pe) ? 100 / pe : null, formula: "trailing EPS ÷ price", reason: "P/E not available" }),
  );

  const divCr = v.snapshot?.dividendCr ?? (last && isNum(last.v.dividendsPaid) ? -last.v.dividendsPaid : null);
  out.push(
    metric({
      key: "dividendYieldPct", section: S, label: "Dividend yield", unit: "pct", period: P,
      value: isNum(mcap) && isNum(divCr) ? pctOf(divCr, mcap) : null,
      formula: "latest fiscal-year dividend ÷ market capitalisation",
      note: v.snapshot?.dividendCr == null && isNum(divCr) ? "dividends paid in the cash-flow statement used" : null,
      reason: "dividend or share count not available",
    }),
  );

  if (industrial) {
    const ev = ctx.enterpriseValueCr;
    const ttmEbitda = ttm?.v.operatingProfit;
    const ttmRevenue = ttm?.v.revenue;
    out.push(
      metric({ key: "enterpriseValueCr", section: S, label: "Enterprise value", unit: "inr_cr", period: P, value: ev, formula: "market capitalisation + borrowings incl. leases − cash", reason: "share count or balance sheet not available" }),
      metric({
        key: "evToEbitda", section: S, label: "EV to EBITDA", unit: "x", period: ttm ? `${P}, EBITDA ${ttm.label}` : P,
        value: isNum(ev) && isNum(ttmEbitda) && ttmEbitda > 0 ? ev / ttmEbitda : null,
        formula: "enterprise value ÷ trailing EBITDA", reason: "EV or positive EBITDA not available",
      }),
      metric({
        key: "evToSales", section: S, label: "EV to sales", unit: "x", period: ttm ? `${P}, revenue ${ttm.label}` : P,
        value: isNum(ev) && isNum(ttmRevenue) && ttmRevenue > 0 ? ev / ttmRevenue : null,
        formula: "enterprise value ÷ trailing revenue", reason: "EV or revenue not available",
      }),
      metric({
        key: "priceToSales", section: S, label: "Price to sales", unit: "x", period: P,
        value: isNum(mcap) && isNum(ttmRevenue) && ttmRevenue > 0 ? mcap / ttmRevenue : null,
        formula: "market capitalisation ÷ trailing revenue", reason: "share count or revenue not available",
      }),
      metric({
        key: "fcfYieldPct", section: S, label: "Free cash flow yield", unit: "pct", period: last ? `${P}, FCF ${last.label}` : P,
        value: isNum(mcap) && last ? pctOf(freeCashFlow(last.v), mcap) : null,
        formula: "latest fiscal-year free cash flow ÷ market capitalisation", reason: "free cash flow or share count not available",
      }),
    );
  }

  // Relative valuation: against the source's own history and industry, and against the peer median.
  const s = v.snapshot;
  const rel = (key: string, label: string, mine: number | null, theirs: number | null | undefined, against: string) =>
    metric({
      key, section: S, label, unit: "pct", period: P,
      value: isNum(mine) && isNum(theirs) && theirs > 0 ? (mine / theirs - 1) * 100 : null,
      formula: `(mine ÷ ${against} − 1); positive = premium`, reason: `${against} not available`,
    });
  out.push(
    rel("peVsOwnMedian5yPct", "P/E vs own 5-year median", pe, s?.peMedian5y, "the stock's 5-year median P/E (source)"),
    rel("peVsIndustryPct", "P/E vs industry median", pe, s?.industryPeMedian, "the industry median P/E (source)"),
  );
  const peers = v.peers;
  const enough = (pick: (r: NonNullable<typeof peers>["rows"][number]) => number | null) =>
    peers ? peers.rows.filter((r) => !r.isSubject && isNum(pick(r))).length >= 3 : false;
  const peerMedian = (pick: (r: NonNullable<typeof peers>["rows"][number]) => number | null) =>
    peers && enough(pick) ? median(peers.rows.filter((r) => !r.isSubject).map(pick).filter(isNum)) : null;
  out.push(
    rel("peVsPeersPct", "P/E vs peer median", pe, peerMedian((r) => r.pe), "the peer median P/E"),
    rel("pbVsPeersPct", "P/B vs peer median", div(mcap, equity), peerMedian((r) => r.pb), "the peer median P/B"),
  );
  if (industrial) {
    out.push(rel("evToEbitdaVsPeersPct", "EV/EBITDA vs peer median", div(ctx.enterpriseValueCr, ttm?.v.operatingProfit ?? null), peerMedian((r) => r.evEbitda), "the peer median EV/EBITDA"));
  }
  return out;
}

export interface EarningsPoint {
  availableFrom: IsoDate;
  eps: number;
  label: string;
}

/**
 * Trailing EPS as the market could have known it: fiscal-year EPS from its results deadline, then TTM EPS
 * from each quarter's deadline once four consecutive quarters exist.
 */
export function earningsTimeline(v: FundamentalView): EarningsPoint[] {
  const pts: EarningsPoint[] = [];
  for (const y of v.years) if (isNum(y.v.eps)) pts.push({ availableFrom: resultsDeadline(y.periodEnd, "FY", v.fiscalYearEndMonth), eps: y.v.eps, label: y.label });
  for (let i = 3; i < v.quarters.length; i++) {
    const four = v.quarters.slice(i - 3, i + 1);
    const months = four.map((q) => Number(q.periodEnd.slice(0, 4)) * 12 + Number(q.periodEnd.slice(5, 7)));
    if (months.some((m, j) => j > 0 && m - months[j - 1]! !== 3)) continue;
    if (four.some((q) => !isNum(q.v.eps))) continue;
    const q = four[3]!;
    pts.push({ availableFrom: resultsDeadline(q.periodEnd, "Q", v.fiscalYearEndMonth), eps: four.reduce((a, b) => a + b.v.eps!, 0), label: `TTM to ${q.label}` });
  }
  // Where a fiscal year and its fourth quarter share a deadline, keep the quarterly TTM (same figure, finer label).
  const isTtm = (p: EarningsPoint) => Number(p.label.startsWith("TTM"));
  pts.sort((a, b) => a.availableFrom.localeCompare(b.availableFrom) || isTtm(a) - isTtm(b));
  return pts;
}

export interface PeBand {
  months: number;
  median: number | null;
  min: number | null;
  max: number | null;
  current: number | null;
  /** Share of months with a P/E at or below the current one, percent. */
  percentile: number | null;
}

/**
 * The stock's own P/E history at month ends, from adjusted closes and the earnings timeline. Months with
 * no positive trailing EPS are skipped. `epsBasisFactor` aligns statement EPS with the closes' share basis.
 */
export function peBand(closes: readonly ClosePoint[], timeline: readonly EarningsPoint[], epsBasisFactor = 1): PeBand {
  const monthEnds: ClosePoint[] = [];
  for (let i = 0; i < closes.length; i++) {
    const next = closes[i + 1];
    if (!next || next.date.slice(0, 7) !== closes[i]!.date.slice(0, 7)) monthEnds.push(closes[i]!);
  }
  const pes: number[] = [];
  let j = -1;
  for (const c of monthEnds) {
    while (j + 1 < timeline.length && timeline[j + 1]!.availableFrom <= c.date) j++;
    const eps = j >= 0 ? timeline[j]!.eps * epsBasisFactor : null;
    if (isNum(eps) && eps > 0) pes.push(c.close / eps);
  }
  const current = pes.at(-1) ?? null;
  if (pes.length < 24) return { months: pes.length, median: null, min: null, max: null, current, percentile: null };
  return {
    months: pes.length,
    median: median(pes),
    min: Math.min(...pes),
    max: Math.max(...pes),
    current,
    percentile: current != null ? (pes.filter((p) => p <= current).length / pes.length) * 100 : null,
  };
}

export const statementsDateOf = (retrievedAt: string | undefined): IsoDate | null => (retrievedAt ? istDate(new Date(retrievedAt)) : null);
