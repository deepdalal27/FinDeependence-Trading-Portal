import { describe, expect, it } from "vitest";
import { DEFAULT_RISK_SETTINGS } from "@fd/quant";
import type { PortfolioData, StockFacts, TradeRow } from "@/lib/server/userdata";
import { adjustCloses, buildPortfolio } from "./portfolio";

const D = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];
const closes = (values: number[], dates = D) => values.map((close, i) => ({ date: dates[i]!, close }));
const facts = (symbol: string, over: Partial<StockFacts> = {}): StockFacts => ({
  symbol, name: `${symbol} Ltd`, sector: "Energy", cap: "LARGE", swing: null, positional: null, signalStop: null, ...over,
});
let nextId = 1;
const t = (symbol: string, side: "BUY" | "SELL", date: string, quantity: number, price: number, charges = 0): TradeRow => ({
  id: nextId++, symbol, side, date, quantity, price, charges, note: null,
});

function data(over: Partial<PortfolioData>): PortfolioData {
  return {
    trades: [], plans: [], events: new Map(), closes: new Map(), nifty: closes([100, 101, 102, 103, 104]), facts: new Map(),
    settings: DEFAULT_RISK_SETTINGS, settingsSaved: false, session: D.at(-1)!, historyFrom: D[0]!, ...over,
  };
}

describe("buildPortfolio", () => {
  it("is empty without trades", () => {
    const v = buildPortfolio(data({}));
    expect(v.empty).toBe(true);
    expect(v.holdings).toEqual([]);
    expect(v.curve).toEqual([]);
    expect(v.issues).toEqual([]);
    expect(v.summary.total).toBe(DEFAULT_RISK_SETTINGS.capital);
  });

  it("flags a stop that was hit and a target reached, and the last session's change", () => {
    const v = buildPortfolio(
      data({
        trades: [t("AAA", "BUY", D[0]!, 10, 100), t("BBB", "BUY", D[0]!, 10, 100)],
        closes: new Map([["AAA", closes([100, 98, 96, 95, 94])], ["BBB", closes([100, 105, 110, 115, 120])]]),
        plans: [
          { symbol: "AAA", stop: 95, target: 120, basisDate: D[0]! },
          { symbol: "BBB", stop: 90, target: 118, basisDate: D[0]! },
        ],
        facts: new Map([["AAA", facts("AAA")], ["BBB", facts("BBB")]]),
      }),
    );
    const [bbb, aaa] = v.holdings;
    expect(bbb).toMatchObject({ symbol: "BBB", atTarget: true, belowStop: false, riskToStop: 300 });
    expect(aaa).toMatchObject({ symbol: "AAA", belowStop: true, atTarget: false, riskToStop: 0 });
    expect(aaa!.dayChangePct).toBeCloseTo(-100 / 95, 9);
    expect(v.summary.dayChange).toBeCloseTo(10 * (94 - 95) + 10 * (120 - 115), 9);
    expect(v.breaches).toEqual([]);
  });

  it("reports holdings without stops in one line", () => {
    const v = buildPortfolio(
      data({
        trades: [t("AAA", "BUY", D[0]!, 1, 100), t("BBB", "BUY", D[0]!, 1, 100), t("CCC", "BUY", D[0]!, 1, 100)],
        closes: new Map(["AAA", "BBB", "CCC"].map((s) => [s, closes([100, 100, 100, 100, 100])])),
      }),
    );
    expect(v.breaches).toEqual([{ code: "NO_STOP", key: "portfolio", message: "3 holdings have no stop, so their risk is open-ended: AAA, BBB, CCC" }]);
  });

  it("says when a price is missing or old, and leaves an unpriced holding out of the totals", () => {
    const v = buildPortfolio(
      data({
        trades: [t("AAA", "BUY", D[0]!, 10, 100), t("OLD", "BUY", D[0]!, 10, 50), t("NOP", "BUY", D[0]!, 10, 20)],
        closes: new Map([["AAA", closes([100, 100, 100, 100, 100])], ["OLD", closes([50, 51, 52])]]),
      }),
    );
    expect(v.holdings.find((h) => h.symbol === "OLD")).toMatchObject({ close: 52, closeDate: D[2], stale: true, dayChangePct: null });
    expect(v.holdings.find((h) => h.symbol === "NOP")).toMatchObject({ close: null, value: null, weightPct: null });
    expect(v.summary.holdingsValue).toBe(1000 + 520);
    expect(v.issues).toEqual([
      "NOP has no stored price for the sessions it was held: its value is left out of the totals.",
      `OLD last closed on ${D[2]}, before the latest session (${D[4]}): its value uses that close.`,
    ]);
  });

  it("warns when purchases exceed the capital, and leaves out a chart it cannot draw", () => {
    const v = buildPortfolio(
      data({
        trades: [t("AAA", "BUY", D[0]!, 100, 100)],
        closes: new Map([["AAA", closes([100, 90, 80, 70, 60])]]),
        settings: { ...DEFAULT_RISK_SETTINGS, capital: 10_000 },
      }),
    );
    expect(v.summary.cash).toBe(0);
    expect(v.curve).toHaveLength(5);
    // Bought twice the capital, then the price halved: the value reaches zero and the chart cannot index it.
    const short = buildPortfolio(data({ trades: [t("AAA", "BUY", D[0]!, 200, 100)], closes: new Map([["AAA", closes([100, 60, 50, 45, 40])]]), settings: { ...DEFAULT_RISK_SETTINGS, capital: 10_000 } }));
    expect(short.summary.cash).toBe(-10_000);
    expect(short.curve).toEqual([]);
    expect(short.issues.at(-1)).toMatch(/^Your purchases are more than the trading capital in Settings/);
  });

  it("reports a sale of more shares than were held", () => {
    const v = buildPortfolio(
      data({
        trades: [t("AAA", "BUY", D[0]!, 10, 100), t("AAA", "SELL", D[1]!, 15, 110, 15)],
        closes: new Map([["AAA", closes([100, 110, 110, 110, 110])]]),
      }),
    );
    expect(v.holdings).toEqual([]);
    expect(v.closed).toEqual([{ symbol: "AAA", name: null, realised: 100 - 10 }]);
    expect(v.issues).toEqual([`A sale of 15 AAA on ${D[1]} with only 10 held: the extra 5 are left out.`]);
  });

  it("puts closes and trades in today's shares after a bonus", () => {
    const events = new Map([["AAA", [{ exDate: D[2]!, adjustmentFactor: 0.5 }]]]);
    expect(adjustCloses(closes([200, 210, 105]), events.get("AAA"))).toEqual(closes([100, 105, 105]));
    const v = buildPortfolio(data({ trades: [t("AAA", "BUY", D[0]!, 10, 200)], closes: new Map([["AAA", closes([200, 210, 105, 106, 107])]]), events }));
    expect(v.holdings[0]).toMatchObject({ shares: 20, averageCost: 100, close: 107 });
    expect(v.curve.map((p) => p.value - DEFAULT_RISK_SETTINGS.capital)).toEqual([0, 100, 100, 120, 140]);
  });
});
