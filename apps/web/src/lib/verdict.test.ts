import { describe, expect, it } from "vitest";
import type { BacktestVerdictRow } from "@/lib/server/queries";
import { MIN_TRADES, verdictFor } from "./verdict";

const run = (o: Partial<BacktestVerdictRow>): BacktestVerdictRow => ({
  id: 1,
  horizon: "POSITIONAL",
  fromDate: "2021-09-29",
  toDate: "2026-12-07",
  universe: "archive",
  trades: 8302,
  expectancyPct: 0.16,
  expectancyLowPct: -0.14,
  expectancyHighPct: 0.46,
  winRate: 0.384,
  profitFactor: 1.03,
  cagrPct: 1.82,
  maxDrawdownPct: 33.5,
  benchmarkCagrPct: 7.68,
  createdAt: "2026-12-08T06:58:04Z",
  ...o,
});

describe("verdictFor", () => {
  it("calls an interval that spans zero inconclusive, and says when the portfolio trailed Nifty 50", () => {
    const v = verdictFor(run({}));
    expect(v.kind).toBe("INCONCLUSIVE");
    expect(v.text).toContain("Not validated");
    expect(v.text).toContain("+0.16% a trade after costs, 95% interval -0.14% to +0.46%");
    expect(v.text).toContain("trailed Nifty 50 (+1.8% a year against +7.7%)");
  });

  it("reports a loss when the whole interval is below zero", () => {
    const v = verdictFor(run({ horizon: "SWING", expectancyPct: -0.28, expectancyLowPct: -0.4, expectancyHighPct: -0.17, cagrPct: -17 }));
    expect(v.kind).toBe("LOST");
    expect(v.text).toMatch(/^Not validated: the backtest lost money/);
  });

  it("never calls a positive backtest validated", () => {
    const v = verdictFor(run({ expectancyPct: 0.5, expectancyLowPct: 0.1, expectancyHighPct: 0.9, cagrPct: 9 }));
    expect(v.kind).toBe("POSITIVE");
    expect(v.text).toContain("not yet confirmed on later data");
    expect(v.text).not.toContain("trailed");
  });

  it("says nothing either way on too few trades or no run", () => {
    expect(verdictFor(run({ trades: MIN_TRADES - 1 })).kind).toBe("TOO_FEW");
    expect(verdictFor(run({ expectancyLowPct: null })).kind).toBe("TOO_FEW");
    expect(verdictFor(undefined).kind).toBe("NOT_TESTED");
  });
});
