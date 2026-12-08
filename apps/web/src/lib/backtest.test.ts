import { describe, expect, it } from "vitest";
import type { TradeStats } from "@fd/quant";
import { dateRange, foldLabel, quarterWeighted } from "./backtest";

const stats = (expectancyPct: number | null): TradeStats => ({
  trades: 10, wins: 4, winRate: 0.4, winRateLow: 0.2, winRateHigh: 0.6, averageWinPct: 5, averageLossPct: -3,
  expectancyPct, expectancyLowPct: null, expectancyHighPct: null, expectancyR: null, profitFactor: 1, averageSessions: 5,
});

describe("quarterWeighted", () => {
  it("counts each quarter once, whatever its trade count", () => {
    const q = quarterWeighted([
      { from: "2023-04-10", to: "2023-07-10", stats: { ...stats(8.154), trades: 533 } },
      { from: "2024-10-22", to: "2025-01-24", stats: { ...stats(-6.06), trades: 293 } },
      { from: "2025-01-27", to: "2025-05-02", stats: stats(-1) },
      { from: "2026-11-12", to: "2026-12-07", stats: stats(null) },
    ]);
    expect(q.mean).toBeCloseTo((8.154 - 6.06 - 1) / 3, 10);
    expect(q).toMatchObject({ positive: 1, total: 3 });
    expect(quarterWeighted([]).mean).toBeNull();
  });
});

describe("labels", () => {
  it("names folds by month and year", () => {
    expect(foldLabel("2021-09-29", "2021-12-29")).toBe("Sept–Dec 2021"); // en-IN writes September "Sept"
    expect(foldLabel("2021-12-30", "2022-03-31")).toBe("Dec 2021–Mar 2022");
  });

  it("writes date ranges without repeating the year or month", () => {
    expect(dateRange("2026-08-17", "2026-08-24")).toBe("17–24 Aug 2026");
    expect(dateRange("2026-05-02", "2026-11-25")).toBe("2 May–25 Nov 2026");
    expect(dateRange("2024-05-02", "2026-11-25")).toBe("2 May 2024–25 Nov 2026");
  });
});
