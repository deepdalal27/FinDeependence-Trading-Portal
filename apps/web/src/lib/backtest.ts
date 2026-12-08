/**
 * Pure helpers for the backtest pages: summaries of a stored run that the UI shows but the job does not store.
 */
import type { BacktestSummary } from "@/lib/server/queries";
import { formatDate } from "@/lib/format";

/** Mean of the quarterly folds' expectancies (each quarter counts once) and how many were positive. */
export function quarterWeighted(folds: BacktestSummary["byFold"]): { mean: number | null; positive: number; total: number } {
  const xs = folds.map((f) => f.stats.expectancyPct).filter((v): v is number => v != null && Number.isFinite(v));
  return { mean: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null, positive: xs.filter((v) => v > 0).length, total: xs.length };
}

const MONTH = (iso: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", month: "short" }).format(new Date(`${iso}T00:00:00Z`));

/** "17–24 Aug 2026", "2 May–25 Nov 2026" or "2 May 2024–25 Nov 2026". */
export function dateRange(from: string, to: string): string {
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${formatDate(from)}–${formatDate(to)}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8, 10))}–${formatDate(to)}`;
  return `${formatDate(from, { year: false })}–${formatDate(to)}`;
}

/** "Sep–Dec 2021", or "Dec 2021–Mar 2022" across a year end. */
export function foldLabel(from: string, to: string): string {
  const [y1, y2] = [from.slice(0, 4), to.slice(0, 4)];
  return y1 === y2 ? `${MONTH(from)}–${MONTH(to)} ${y1}` : `${MONTH(from)} ${y1}–${MONTH(to)} ${y2}`;
}
