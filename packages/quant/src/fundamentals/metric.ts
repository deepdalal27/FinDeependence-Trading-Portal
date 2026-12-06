import { formatCrore } from "@fd/core";
import { isNum } from "../series.js";

/**
 * The unit of output of the fundamental engine. Every figure says whether it is copied from the source
 * ("reported") or computed here ("calculated"), how, for which period, and why it is missing when it is.
 */
export type MetricUnit = "pct" | "pp" | "x" | "inr_cr" | "inr" | "days" | "count";
export type MetricSection =
  | "growth"
  | "profitability"
  | "health"
  | "efficiency"
  | "quality"
  | "lender"
  | "ownership"
  | "valuation";

export interface Metric {
  key: string;
  section: MetricSection;
  label: string;
  value: number | null;
  unit: MetricUnit;
  /** The period(s) the value describes: "FY26", "FY23→FY26", "TTM to Q2 FY27". */
  period: string | null;
  basis: "reported" | "calculated";
  formula: string;
  /** Why the value is null. */
  reason: string | null;
  /** A caveat that applies even though the value exists. */
  note: string | null;
}

export type MetricInput = Omit<Metric, "reason" | "note" | "basis" | "period"> &
  Partial<Pick<Metric, "reason" | "note" | "basis" | "period">>;

export function metric(m: MetricInput): Metric {
  const value = m.value != null && Number.isFinite(m.value) ? m.value : null;
  return {
    key: m.key,
    section: m.section,
    label: m.label,
    value,
    unit: m.unit,
    period: m.period ?? null,
    basis: m.basis ?? "calculated",
    formula: m.formula,
    reason: value == null ? (m.reason ?? "insufficient data") : null,
    note: m.note ?? null,
  };
}


export function div(a: number | null | undefined, b: number | null | undefined): number | null {
  return isNum(a) && isNum(b) && b !== 0 ? a / b : null;
}

export function pctOf(a: number | null | undefined, b: number | null | undefined): number | null {
  const r = div(a, b);
  return r == null ? null : r * 100;
}

export function sum(xs: ReadonlyArray<number | null>): number | null {
  let s = 0;
  for (const x of xs) {
    if (!isNum(x)) return null;
    s += x;
  }
  return xs.length > 0 ? s : null;
}

export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Sample standard deviation. */
export function stdev(xs: readonly number[]): number | null {
  if (xs.length < 2) return null;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

/** Compound annual growth in percent. Undefined (null) unless both ends are positive. */
export function cagrPct(start: number | null | undefined, end: number | null | undefined, years: number): number | null {
  if (!isNum(start) || !isNum(end) || years <= 0 || start <= 0 || end <= 0) return null;
  return (Math.pow(end / start, 1 / years) - 1) * 100;
}

/** Simple growth in percent. Null when the base is not positive: growth from a loss is not meaningful. */
export function growthPct(prev: number | null | undefined, cur: number | null | undefined): number | null {
  if (!isNum(prev) || !isNum(cur) || prev <= 0) return null;
  return (cur / prev - 1) * 100;
}

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** "₹58,607 Cr", "-₹22.5 Cr": amounts in crore for notes and interpretations. */
export const crore = (x: number): string => formatCrore(x, Math.abs(x) < 100 ? 1 : 0);
