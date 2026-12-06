/**
 * Discounted cash flow on free cash flow to the firm, with a reverse DCF that solves for the growth the
 * market price implies. This is a model under stated assumptions, not a price target: every input is
 * returned with the result, and the engine refuses when the history cannot support it.
 *
 * FCF here is operating cash flow − capex. Under Ind AS, interest paid usually sits in financing cash flow,
 * so this approximates cash flow to the firm: it is discounted at a firm-level rate and net debt is
 * subtracted to reach equity value.
 */
import { isNum } from "../series.js";
import { clamp } from "./metric.js";

export interface DcfAssumptions {
  /** Firm discount rate (WACC), percent. */
  discountRatePct: number;
  /** Perpetual growth after the explicit period, percent. Must be below the discount rate. */
  terminalGrowthPct: number;
  /** Explicit forecast years; growth fades linearly from the initial rate to the terminal rate. */
  years: number;
  /** Growth in the first forecast year, percent. */
  initialGrowthPct: number;
  /** Starting free cash flow, ₹ crore. */
  baseFcfCr: number;
}

export const DEFAULT_DCF = {
  discountRatePct: 12,
  terminalGrowthPct: 5,
  years: 10,
  /** Initial growth defaults to the 5-year revenue CAGR (3-year if shorter), bounded to this range. */
  minInitialGrowthPct: 0,
  maxInitialGrowthPct: 20,
} as const;

export interface DcfValue {
  enterpriseValueCr: number;
  presentValueOfForecastCr: number;
  presentValueOfTerminalCr: number;
}

/** Enterprise value from the fading-growth model. */
export function dcfEnterpriseValue(a: DcfAssumptions): DcfValue {
  const r = a.discountRatePct / 100;
  const gT = a.terminalGrowthPct / 100;
  const g0 = a.initialGrowthPct / 100;
  if (!(r > gT)) throw new RangeError("discount rate must exceed terminal growth");
  if (!Number.isInteger(a.years) || a.years < 1) throw new RangeError("years must be a positive integer");
  let fcf = a.baseFcfCr;
  let pv = 0;
  for (let t = 1; t <= a.years; t++) {
    const g = a.years === 1 ? g0 : g0 + ((gT - g0) * (t - 1)) / (a.years - 1);
    fcf *= 1 + g;
    pv += fcf / (1 + r) ** t;
  }
  const terminal = (fcf * (1 + gT)) / (r - gT);
  const pvTerminal = terminal / (1 + r) ** a.years;
  return { enterpriseValueCr: pv + pvTerminal, presentValueOfForecastCr: pv, presentValueOfTerminalCr: pvTerminal };
}

/**
 * The initial growth (percent) at which the model's enterprise value equals `targetEvCr`, by bisection.
 * Null when no growth between −50% and +100% a year gets there.
 */
export function impliedInitialGrowth(targetEvCr: number, a: Omit<DcfAssumptions, "initialGrowthPct">): number | null {
  if (!isNum(targetEvCr) || targetEvCr <= 0 || a.baseFcfCr <= 0) return null;
  const ev = (g: number) => dcfEnterpriseValue({ ...a, initialGrowthPct: g }).enterpriseValueCr;
  let lo = -50;
  let hi = 100;
  if (ev(lo) > targetEvCr || ev(hi) < targetEvCr) return null;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (ev(mid) < targetEvCr) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface DcfResult {
  status: "OK" | "NOT_APPLICABLE" | "INSUFFICIENT_DATA";
  reason: string | null;
  assumptions: DcfAssumptions | null;
  enterpriseValueCr: number | null;
  equityValueCr: number | null;
  valuePerShare: number | null;
  /** Model value per share vs the reference price, percent. */
  upsidePct: number | null;
  /** Initial growth the current enterprise value implies, percent (reverse DCF). */
  impliedInitialGrowthPct: number | null;
  /** Share of the model value that comes from the terminal value, percent. */
  terminalValueSharePct: number | null;
  disclaimer: string;
}

export const DCF_DISCLAIMER = "Model estimate under the stated assumptions; not a price target or a forecast.";

export function notApplicable(status: "NOT_APPLICABLE" | "INSUFFICIENT_DATA", reason: string): DcfResult {
  return {
    status, reason, assumptions: null, enterpriseValueCr: null, equityValueCr: null, valuePerShare: null, upsidePct: null,
    impliedInitialGrowthPct: null, terminalValueSharePct: null, disclaimer: DCF_DISCLAIMER,
  };
}

export interface DcfInputs {
  /** Free cash flow by fiscal year, oldest first (null where not computable). */
  fcfHistoryCr: ReadonlyArray<number | null>;
  revenueCagr5yPct: number | null;
  revenueCagr3yPct: number | null;
  netDebtCr: number | null;
  /** Shares on the reference price's basis. */
  shares: number | null;
  price: number | null;
  /** Market enterprise value at the reference price, for the reverse DCF. */
  marketEvCr: number | null;
}

/** Runs the DCF when the history supports it: 5 years of FCF, positive in at least 3, and a positive 3-year average. */
export function runDcf(inputs: DcfInputs, overrides: Partial<DcfAssumptions> = {}): DcfResult {
  const fcf = inputs.fcfHistoryCr.slice(-5);
  if (fcf.length < 5 || fcf.some((x) => !isNum(x))) return notApplicable("INSUFFICIENT_DATA", "needs 5 fiscal years of operating cash flow and capex");
  const values = fcf as number[];
  if (values.filter((x) => x > 0).length < 3) return notApplicable("NOT_APPLICABLE", "free cash flow was negative in 3 or more of the last 5 years");
  const base3 = (values[2]! + values[3]! + values[4]!) / 3;
  if (!(base3 > 0) && overrides.baseFcfCr == null) return notApplicable("NOT_APPLICABLE", "3-year average free cash flow is not positive");
  if (!isNum(inputs.netDebtCr) || !isNum(inputs.shares) || inputs.shares <= 0) return notApplicable("INSUFFICIENT_DATA", "net debt or share count not available");

  const growthSource = inputs.revenueCagr5yPct ?? inputs.revenueCagr3yPct;
  const assumptions: DcfAssumptions = {
    discountRatePct: overrides.discountRatePct ?? DEFAULT_DCF.discountRatePct,
    terminalGrowthPct: overrides.terminalGrowthPct ?? DEFAULT_DCF.terminalGrowthPct,
    years: overrides.years ?? DEFAULT_DCF.years,
    initialGrowthPct: overrides.initialGrowthPct ?? clamp(growthSource ?? DEFAULT_DCF.minInitialGrowthPct, DEFAULT_DCF.minInitialGrowthPct, DEFAULT_DCF.maxInitialGrowthPct),
    baseFcfCr: overrides.baseFcfCr ?? base3,
  };
  if (!(assumptions.discountRatePct > assumptions.terminalGrowthPct)) return notApplicable("NOT_APPLICABLE", "discount rate must exceed terminal growth");
  const v = dcfEnterpriseValue(assumptions);
  const equity = v.enterpriseValueCr - inputs.netDebtCr;
  const { initialGrowthPct: _ignored, ...rest } = assumptions;
  const positive = equity > 0;
  const perShare = positive ? (equity * 1e7) / inputs.shares : null;
  return {
    status: positive ? "OK" : "NOT_APPLICABLE",
    reason: positive ? null : "net debt exceeds the modelled value of the business, so equity has no positive value under these assumptions",
    assumptions,
    enterpriseValueCr: v.enterpriseValueCr,
    equityValueCr: equity,
    valuePerShare: perShare,
    upsidePct: perShare != null && isNum(inputs.price) && inputs.price > 0 ? (perShare / inputs.price - 1) * 100 : null,
    impliedInitialGrowthPct: isNum(inputs.marketEvCr) ? impliedInitialGrowth(inputs.marketEvCr, rest) : null,
    terminalValueSharePct: (v.presentValueOfTerminalCr / v.enterpriseValueCr) * 100,
    disclaimer: DCF_DISCLAIMER,
  };
}
