import type { RiskItem } from "@/components/market";
import type { BacktestVerdictRow, BreadthPoint, FilterCount, RegimeNow } from "@/lib/server/queries";
import { FILTER_LABEL, HORIZON_LABEL, daysSince, formatDate, int, level } from "@/lib/format";
import { verdictFor } from "@/lib/verdict";

/** Data older than this many calendar days is stale. */
export const STALE_DAYS = 4;

/**
 * The risks worth reading before acting on anything, most serious first: old data, the market regime and its
 * volatility, weak breadth, what the backtests say about the rules, and what the hard filters blocked.
 */
export function buildRisks(input: {
  session: string | null;
  now: Date;
  regime: RegimeNow | null;
  breadth: BreadthPoint | undefined;
  filters: FilterCount[];
  verdicts: BacktestVerdictRow[];
}): RiskItem[] {
  const out: RiskItem[] = [];
  const { session, regime, breadth } = input;

  if (!session) out.push({ tone: "down", text: "No analysed session in the database yet." });
  else if (daysSince(session, input.now) > STALE_DAYS)
    out.push({ tone: "down", text: `Prices are from ${formatDate(session)}, ${daysSince(session, input.now)} days ago: the daily load may have failed.` });

  if (regime?.label === "BEARISH")
    out.push({ tone: "down", text: "Bearish market: the rules give no buy calls while it lasts, since one stock's strength is not enough against the market." });
  else if (regime?.label === "SIDEWAYS") out.push({ tone: "warn", text: "Sideways market: the rules give no strong buys until it turns bullish." });
  else if (!regime || regime.label === "INSUFFICIENT_DATA") out.push({ tone: "warn", text: "The market regime is not known: buy calls are capped at buy." });

  const vol = regime?.report.volatility;
  if (vol?.state === "EXTREME" || vol?.state === "ELEVATED") {
    const detail = vol.vix != null ? `India VIX ${level(vol.vix)}${vol.vixPercentile != null ? `, ${Math.round(vol.vixPercentile)}th percentile of a year` : ""}` : "";
    out.push({ tone: vol.state === "EXTREME" ? "down" : "warn", text: `Volatility ${vol.state === "EXTREME" ? "extreme" : "elevated"}${detail ? ` (${detail})` : ""}: stops are hit more often.` });
  }

  if (breadth && breadth.with200 > 0) {
    const p200 = (breadth.above200 / breadth.with200) * 100;
    if (p200 < 40) out.push({ tone: "warn", text: `Only ${p200.toFixed(0)}% of stocks are above their 200-day average.` });
  }
  if (breadth && breadth.newLows > Math.max(10, breadth.newHighs * 2))
    out.push({ tone: "warn", text: `${int(breadth.newLows)} stocks at 52-week lows against ${int(breadth.newHighs)} at highs.` });

  for (const note of regime?.report.notes ?? []) out.push({ tone: "muted", text: `Regime: ${note}.` });

  for (const h of ["SWING", "POSITIONAL"] as const) {
    const v = verdictFor(input.verdicts.find((r) => r.horizon === h));
    out.push({ tone: v.kind === "POSITIVE" ? "muted" : v.kind === "LOST" ? "down" : "warn", text: `${HORIZON_LABEL[h]} calls: ${v.text}` });
  }
  out.push({ tone: "muted", text: "Investment calls are made only for companies whose results filings have been read; the rest show insufficient data." });

  const blocked = input.filters.filter((f) => f.n > 0);
  if (blocked.length)
    out.push({
      tone: "muted",
      text: `Hard filters block calls today: ${blocked.map((f) => `${(FILTER_LABEL[f.code] ?? f.code).toLowerCase()} ${int(f.n)}`).join(", ")}.`,
    });
  return out;
}
