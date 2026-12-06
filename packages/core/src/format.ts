/** Number formatting for Indian markets: lakh/crore digit grouping (en-IN), ₹ prefix. */

const nf = (min: number, max: number) =>
  new Intl.NumberFormat("en-IN", { minimumFractionDigits: min, maximumFractionDigits: max });

const NA = "—";

export function formatInr(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return NA;
  const sign = value < 0 ? "-" : "";
  return `${sign}₹${nf(decimals, decimals).format(Math.abs(value))}`;
}

/** Formats a rupee amount already expressed in crore, e.g. 110757 → "₹1,10,757 Cr". */
export function formatCrore(valueCr: number | null | undefined, decimals = 0): string {
  if (valueCr == null || !Number.isFinite(valueCr)) return NA;
  return `${formatInr(valueCr, decimals)} Cr`;
}

export function formatNumber(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return NA;
  return nf(decimals, decimals).format(value);
}

/** Signed percentage, e.g. 0.0123 → "+1.23%" when `fraction` is true, or 1.23 → "+1.23%". */
export function formatPct(value: number | null | undefined, decimals = 2, fraction = false): string {
  if (value == null || !Number.isFinite(value)) return NA;
  const v = fraction ? value * 100 : value;
  const s = nf(decimals, decimals).format(Math.abs(v));
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${s}%`;
}
