import type { BacktestVerdictRow } from "@/lib/server/queries";
import { pct } from "@/lib/format";

export type VerdictKind = "LOST" | "POSITIVE" | "INCONCLUSIVE" | "TOO_FEW" | "NOT_TESTED";

export interface Verdict {
  kind: VerdictKind;
  /** One sentence, plain words, for the pages that show a call of this horizon. */
  text: string;
}

/** Trades below which a backtest says nothing either way. */
export const MIN_TRADES = 100;

/**
 * What the latest backtest says about a horizon's rules, from the 95% interval of the mean net return per trade.
 * Even a positive result is not validation: rules are chosen on one period and must hold on the next.
 */
export function verdictFor(run: BacktestVerdictRow | undefined): Verdict {
  if (!run || run.trades == null) return { kind: "NOT_TESTED", text: "Not backtested yet: treat these calls as untested." };
  if (run.trades < MIN_TRADES || run.expectancyLowPct == null || run.expectancyHighPct == null) {
    return { kind: "TOO_FEW", text: `Backtest has only ${run.trades} trades: too few to judge.` };
  }
  const span = `${pct(run.expectancyPct)} a trade after costs, 95% interval ${pct(run.expectancyLowPct)} to ${pct(run.expectancyHighPct)}`;
  const trailed =
    run.cagrPct != null && run.benchmarkCagrPct != null && run.cagrPct < run.benchmarkCagrPct
      ? ` and its portfolio trailed Nifty 50 (${pct(run.cagrPct, 1)} a year against ${pct(run.benchmarkCagrPct, 1)})`
      : "";
  if (run.expectancyHighPct < 0) return { kind: "LOST", text: `Not validated: the backtest lost money (${span})${trailed}.` };
  if (run.expectancyLowPct > 0) return { kind: "POSITIVE", text: `Backtest positive (${span})${trailed}, not yet confirmed on later data.` };
  return { kind: "INCONCLUSIVE", text: `Not validated: the backtest is inconclusive (${span})${trailed}.` };
}
