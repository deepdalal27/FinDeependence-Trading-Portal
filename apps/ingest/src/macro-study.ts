/**
 * Tests on a finished backtest's trades whether macro readings would have improved the calls (`pnpm ingest macro-study`).
 * Reads the stored readings and the backtest's result file; changes nothing. The output holds statistics only.
 */
import { MACRO_SERIES } from "@fd/data";
import { readMacroPoints, type Db } from "@fd/db";
import { testConditions, type ConditionTrade } from "@fd/quant";
import type { BacktestTrade } from "./backtest.js";

export async function runMacroStudy(db: Db, file: { summary: { horizon: string; from: string; to: string }; trades: BacktestTrade[] }) {
  const trades: ConditionTrade[] = file.trades.flatMap((t) => (t.result.status === "CLOSED" ? [{ signalDate: t.signalDate, netReturnPct: t.result.netReturnPct }] : []));
  const series: Record<string, Array<{ date: string; value: number }>> = {};
  for (const p of await readMacroPoints(db, Object.keys(MACRO_SERIES), "2000-01-01")) (series[p.series] ??= []).push({ date: p.date, value: p.value });
  // a swing trade lasts up to 3 weeks, a positional one up to 12: blocks at least that long
  const tested = testConditions(trades, series, undefined, { blockMonths: file.summary.horizon === "POSITIONAL" ? 3 : 1 });
  return {
    horizon: file.summary.horizon, from: file.summary.from, to: file.summary.to, closedTrades: trades.length,
    meanNetReturnPct: trades.length ? trades.reduce((a, t) => a + t.netReturnPct, 0) / trades.length : null,
    readings: Object.fromEntries(Object.entries(series).map(([k, v]) => [k, { n: v.length, from: v[0]!.date, to: v.at(-1)!.date }])),
    ...tested,
  };
}
