/**
 * What the load prints about its analytics and data quality.
 *
 * This repository is public, and so are its GitHub Actions logs. There the output keeps to counts, dates and the
 * market as a whole: no company's call, entry, stop or score, and no figure a company reported (those come from
 * sources read for private use). On the owner's computer the full lists are printed.
 */
import { summarizeSignals, type runAnalytics } from "./analytics.js";

type AnalyticsResult = Awaited<ReturnType<typeof runAnalytics>>["result"];

/** The headline numbers of an analytics run, for logs. `publicLog`: nothing about a single company. */
export function summarizeAnalytics(r: AnalyticsResult, publicLog: boolean) {
  const g = r.regime;
  const top = (rep: typeof r.sectorIndices) => rep?.sectors.filter((s) => s.rank != null).slice(0, 5).map((s) => `${s.name} (${s.score?.toFixed(0)}, ${s.quadrant ?? "n/a"})`) ?? [];
  const market = {
    latest: r.latest,
    regime: g && {
      label: g.label, score: g.score, trend: g.trend.score, breadth: g.breadth.score, since: g.since, sessions: g.sessionsInRegime,
      volatility: g.volatility.state, vix: g.volatility.vix, leadership: g.leadership.state, notes: g.notes,
    },
    leadingSectorIndices: top(r.sectorIndices),
    leadingThemes: top(r.thematicIndices),
    leadingSectorComposites: top(r.sectorComposites),
    scores: r.scoreSummary,
    fundamentals: r.fundamentals,
    signals: summarizeSignals(r.signals, r.signalChanges),
  };
  if (publicLog) return market;
  return {
    ...market,
    highestSwing: highest(r.scores, "SWING"),
    highestPositional: highest(r.scores, "POSITIONAL"),
    // Calls: decision support from rule-based scores, not investment advice.
    swingBuys: buys(r.signals, "SWING"),
    positionalBuys: buys(r.signals, "POSITIONAL"),
    signalChanges: r.signalChanges.slice(0, 15).map((c) => `${c.symbol} ${c.horizon.toLowerCase()}: ${c.change}`),
  };
}

function buys(sigs: AnalyticsResult["signals"], h: "SWING" | "POSITIONAL", n = 10) {
  return sigs
    .filter((s) => s.horizon === h && (s.recommendation === "BUY" || s.recommendation === "STRONG_BUY") && s.plan)
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0) || (b.composite ?? 0) - (a.composite ?? 0))
    .slice(0, n)
    .map((s) => `${s.symbol} ${s.recommendation} (confidence ${s.confidence}, ${s.plan!.entryType.toLowerCase()} ${s.plan!.entryLow.toFixed(2)}–${s.plan!.entryHigh.toFixed(2)}, stop ${s.plan!.stop.toFixed(2)}, ${s.plan!.rewardRisk1.toFixed(1)}R)`);
}

function highest(scores: AnalyticsResult["scores"], h: "SWING" | "POSITIONAL" | "INVESTMENT", n = 10) {
  return scores
    .filter((s) => s.horizons[h].status === "SCORED")
    .sort((a, b) => b.horizons[h].composite! - a.horizons[h].composite!)
    .slice(0, n)
    .map((s) => `${s.symbol} ${s.horizons[h].composite!.toFixed(0)} (${s.sector ?? "no sector"}, risk ${s.risk.level ?? "n/a"})`);
}

/** Issues of these kinds are about an index or a request, not about a company's figures: their example may be shown. */
const PUBLIC_EXAMPLES = new Set(["INDEX_BAR", "INGESTION"]);

/** The data-quality report; `publicLog`: counts only, but for an index or a failed request. */
export function publicIssues<T extends { entity: string; example: string }>(issues: readonly T[], publicLog: boolean): Array<Omit<T, "example"> & { example?: string }> {
  return issues.map(({ example, ...r }) => (publicLog && !PUBLIC_EXAMPLES.has(r.entity) ? r : { ...r, example }));
}
