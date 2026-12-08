import { describe, expect, it } from "vitest";
import type { RegimeReport } from "@fd/quant";
import type { BreadthPoint, RegimeNow } from "@/lib/server/queries";
import { buildRisks } from "./risks";

const NOW = new Date("2026-12-08T10:00:00Z");

const regime = (label: string, o: Partial<RegimeReport> = {}): RegimeNow => ({
  date: "2026-12-07",
  label,
  score: 50,
  trendScore: 50,
  breadthScore: 50,
  volatilityState: null,
  leadership: null,
  sessionsInRegime: 3,
  since: "2026-12-03",
  report: {
    volatility: { state: "NORMAL", vix: 12, vixPercentile: 50, benchmarkHv20Pct: 10 },
    notes: [],
    ...o,
  } as RegimeReport,
});

const breadth = (o: Partial<BreadthPoint>): BreadthPoint => ({
  date: "2026-12-07", traded: 2000, advances: 1000, declines: 900, unchanged: 100,
  with50: 1800, above50: 900, with200: 1700, above200: 900, newHighs: 40, newLows: 30, ...o,
});

const texts = (input: Partial<Parameters<typeof buildRisks>[0]>) =>
  buildRisks({ session: "2026-12-07", now: NOW, regime: regime("BULLISH"), breadth: breadth({}), filters: [], verdicts: [], ...input }).map((r) => r.text);

describe("buildRisks", () => {
  it("flags stale prices first", () => {
    const out = buildRisks({ session: "2026-12-01", now: NOW, regime: regime("BULLISH"), breadth: undefined, filters: [], verdicts: [] });
    expect(out[0]!.tone).toBe("down");
    expect(out[0]!.text).toContain("7 days ago");
  });

  it("states what a bearish or sideways market does to the calls", () => {
    expect(texts({ regime: regime("BEARISH") }).join(" ")).toContain("no buy calls");
    expect(texts({ regime: regime("SIDEWAYS") }).join(" ")).toContain("no strong buys");
    expect(texts({ regime: null }).join(" ")).toContain("not known");
  });

  it("warns on high volatility and weak breadth", () => {
    const t = texts({
      regime: regime("BULLISH", { volatility: { state: "EXTREME", vix: 28.4, vixPercentile: 97, benchmarkHv20Pct: 30 } }),
      breadth: breadth({ above200: 500, newLows: 300, newHighs: 20 }),
    }).join(" ");
    expect(t).toContain("Volatility extreme (India VIX 28.40, 97th percentile of a year)");
    expect(t).toContain("Only 29% of stocks are above their 200-day average");
    expect(t).toContain("300 stocks at 52-week lows against 20 at highs");
  });

  it("always says what the backtests found, and counts blocked stocks", () => {
    const t = texts({ filters: [{ code: "LIQUIDITY", n: 812 }, { code: "STALE_DATA", n: 0 }] });
    expect(t.some((x) => x.startsWith("Swing calls: Not backtested yet"))).toBe(true);
    expect(t.some((x) => x.startsWith("Positional calls: Not backtested yet"))).toBe(true);
    expect(t.at(-1)).toBe("Hard filters block calls today: too thinly traded 812.");
  });
});
