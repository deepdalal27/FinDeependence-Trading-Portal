import { describe, expect, it } from "vitest";
import { DEFAULT_REGIME_THRESHOLDS as R, DEFAULT_SCORING_CONFIG as S, DEFAULT_SIGNAL_CONFIG as G } from "@fd/quant";
import { GLOSSARY, GLOSSARY_GROUPS } from "./glossary";

// The glossary explains the rules in words, so its numbers are written out by hand. These checks tie each one to the
// engine setting it describes: when a setting changes, this fails until the explanation is changed with it.
const text = (k: keyof typeof GLOSSARY) => GLOSSARY[k].text;
const swing = G.horizons.SWING;
const positional = G.horizons.POSITIONAL;

describe("glossary numbers match the engine", () => {
  it("market mood thresholds and blend", () => {
    expect(text("regime")).toContain(`trend score is ${R.bullishTrend} or more and participation ${R.breadthNeutral} or more`);
    expect(text("regime")).toContain(`${R.bearishTrend} or less and ${R.breadthNeutral} or less`);
    expect(text("moodScore")).toContain(`trend counts ${R.trendWeight * 100}%, participation ${(1 - R.trendWeight) * 100}%`);
  });

  it("volatility bands and leadership", () => {
    // "Lowest quarter" and "three quarters" are 25 and 75 in words.
    expect([R.vixCalmPct, R.vixElevatedPct]).toEqual([25, 75]);
    expect(text("volatility")).toContain(`extreme above ${R.vixExtremePct}%`);
    expect(text("leadership")).toContain(`(${R.leadershipLookback} sessions)`);
    expect(text("leadership")).toContain(`by ${R.leadershipMarginPp} points or more`);
  });

  it("call bands, the same for swing and positional", () => {
    for (const h of [swing, positional]) {
      expect(text("strongBuy")).toContain(`A score of ${h.strongBuy} or more`);
      expect(text("buy")).toContain(`A score of ${h.buy} or more`);
      expect(text("buy")).toContain(`at least ${h.minRewardRisk} times`);
      expect(text("reduce")).toContain(`a score of ${h.reduce} to ${h.hold}`);
      expect(text("sell")).toContain(`A score under ${h.reduce}`);
      expect(text("rewardRisk")).toContain(`at least ${h.minRewardRisk}R`);
    }
    expect(text("strongBuy")).toContain(`confidence of ${G.strongBuyConfidence} or more`);
  });

  it("holding periods and time stops", () => {
    expect(swing.holding).toBe("2–15 sessions");
    expect(text("swing")).toContain("2 to 15 sessions");
    expect(text("swing")).toContain(`within ${swing.timeStopSessions} sessions`);
    expect(positional.holding).toBe("2–12 weeks");
    expect(text("positional")).toContain("2 to 12 weeks");
    expect(text("positional")).toContain(`within ${positional.timeStopSessions} sessions`);
    expect(G.horizons.INVESTMENT.holding).toBe("6–24 months");
    expect(text("investment")).toContain("6 to 24 months");
  });

  it("hard filters and risk readings", () => {
    expect(text("hardFilters")).toContain(`at least ₹${S.minMedianTradedValueCr} crore a day`);
    expect(text("hardFilters")).toContain(`volatility under ${S.maxHv20Pct}% a year`);
    expect(text("hardFilters")).toContain(`under ${S.maxAtrPct}% of the price`);
    expect(text("liquidity")).toContain(`Under ₹${S.minMedianTradedValueCr} crore a day`);
    expect(text("stockVolatility")).toContain(`Up to ${S.riskBands.hv20Pct[0]}% is calm`);
    expect(text("stockVolatility")).toContain(`above ${S.maxHv20Pct}% blocks any call`);
    expect(text("gaps")).toContain(`${S.gapPct}% or more`);
  });
});

describe("glossary shape", () => {
  it("files every entry under a known group, with a term and a sentence", () => {
    const groups = new Set(GLOSSARY_GROUPS.map((g) => g.key));
    for (const [key, e] of Object.entries(GLOSSARY)) {
      expect(groups.has(e.group), key).toBe(true);
      expect(e.term.trim(), key).not.toBe("");
      expect(e.text, key).toMatch(/\.$/);
    }
  });
});
