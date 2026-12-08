import { describe, expect, it } from "vitest";
import { adjustLevel, adjustTrade, buildLedger, concentration, valueHistory, type LedgerTrade } from "./ledger.js";

const t = (id: number, symbol: string, side: "BUY" | "SELL", date: string, quantity: number, price: number, charges = 0): LedgerTrade => ({
  id, symbol, side, date, quantity, price, charges,
});

describe("adjustTrade", () => {
  it("puts a trade before a split in today's share terms", () => {
    const a = adjustTrade(t(1, "X", "BUY", "2025-01-10", 10, 1000), [{ exDate: "2025-06-02", adjustmentFactor: 0.5 }]);
    expect(a).toMatchObject({ quantity: 20, price: 500, factor: 0.5, enteredQuantity: 10, enteredPrice: 1000 });
  });

  it("leaves a trade on or after the ex-date as it was", () => {
    const events = [{ exDate: "2025-06-02", adjustmentFactor: 0.5 }];
    expect(adjustTrade(t(1, "X", "BUY", "2025-06-02", 10, 500), events)).toMatchObject({ quantity: 10, price: 500, factor: 1 });
    expect(adjustTrade(t(1, "X", "BUY", "2025-07-01", 10, 500), events).factor).toBe(1);
  });

  it("compounds a split and a later bonus", () => {
    const a = adjustTrade(t(1, "X", "BUY", "2024-01-01", 3, 900), [
      { exDate: "2024-05-01", adjustmentFactor: 0.5 },
      { exDate: "2025-05-01", adjustmentFactor: 2 / 3 }, // bonus 1:2
    ]);
    expect(a.factor).toBeCloseTo(1 / 3, 12);
    expect(a.quantity).toBeCloseTo(9, 9);
    expect(a.price).toBeCloseTo(300, 9);
  });
});

describe("adjustLevel", () => {
  it("scales a level set before a split, and only then", () => {
    const events = [{ exDate: "2025-06-02", adjustmentFactor: 0.5 }];
    expect(adjustLevel(900, "2025-05-30", events)).toBe(450);
    expect(adjustLevel(450, "2025-06-02", events)).toBe(450);
    expect(adjustLevel(450, "2025-06-03", [])).toBe(450);
  });
});

describe("buildLedger", () => {
  it("averages buys with their charges and realises sales against the average", () => {
    const l = buildLedger([
      t(1, "INFY", "BUY", "2025-01-02", 10, 1500, 20),
      t(2, "INFY", "BUY", "2025-02-03", 10, 1700, 20),
      t(3, "INFY", "SELL", "2025-03-03", 5, 1800, 15),
    ]);
    const avg = (10 * 1500 + 20 + 10 * 1700 + 20) / 20; // 1602
    expect(l.open).toHaveLength(1);
    expect(l.open[0]).toMatchObject({ symbol: "INFY", shares: 15, openedOn: "2025-01-02", lastTradeOn: "2025-03-03" });
    expect(l.open[0]!.averageCost).toBeCloseTo(avg, 9);
    expect(l.open[0]!.costBasis).toBeCloseTo(15 * avg, 6);
    expect(l.realisedPnl).toBeCloseTo(5 * (1800 - avg) - 15, 6);
    expect(l.open[0]!.realisedPnl).toBeCloseTo(l.realisedPnl, 9);
    expect(l.charges).toBe(55);
    expect(l.cashFlow).toBeCloseTo(-(15000 + 20) - (17000 + 20) + (9000 - 15), 6);
    expect(l.issues).toEqual([]);
  });

  it("closes a holding sold in full and starts afresh on the next buy", () => {
    const l = buildLedger([
      t(1, "TCS", "BUY", "2025-01-02", 4, 4000),
      t(2, "TCS", "SELL", "2025-01-20", 4, 4200),
      t(3, "TCS", "BUY", "2025-02-10", 2, 3900),
    ]);
    expect(l.open).toEqual([expect.objectContaining({ symbol: "TCS", shares: 2, averageCost: 3900, openedOn: "2025-02-10", realisedPnl: 800 })]);
    expect(l.realisedBySymbol.get("TCS")).toBe(800);
  });

  it("orders trades by date and keeps the entry order within a day", () => {
    // Entered out of order: the sale on the 5th must come after both buys of the 3rd.
    const l = buildLedger([t(3, "A", "SELL", "2025-01-05", 15, 120), t(1, "A", "BUY", "2025-01-03", 10, 100), t(2, "A", "BUY", "2025-01-03", 10, 110)]);
    expect(l.issues).toEqual([]);
    expect(l.open[0]).toMatchObject({ shares: 5, averageCost: 105 });
    expect(l.realisedPnl).toBeCloseTo(15 * (120 - 105), 9);
  });

  it("reports a sale of shares not held and counts only what was held", () => {
    const l = buildLedger([t(1, "A", "BUY", "2025-01-03", 10, 100), t(2, "A", "SELL", "2025-01-06", 12, 110, 12), t(3, "B", "SELL", "2025-01-06", 5, 50, 10)]);
    expect(l.open).toEqual([]);
    expect(l.realisedPnl).toBeCloseTo(10 * 10 - 10, 9); // 10 of 12 shares: 10/12 of the charges
    expect(l.charges).toBeCloseTo(10, 9);
    expect(l.cashFlow).toBeCloseTo(-1000 + 1100 - 10, 9);
    expect(l.issues.map((i) => i.tradeId)).toEqual([2, 3]);
    expect(l.issues[0]!.message).toContain("only 10 held");
    expect(l.issues[1]!.message).toContain("no shares held");
  });

  it("adjusts holdings bought before a split", () => {
    const events = new Map([["X", [{ exDate: "2025-06-02", adjustmentFactor: 0.5 }]]]);
    const l = buildLedger([t(1, "X", "BUY", "2025-01-10", 10, 1000), t(2, "X", "BUY", "2025-07-01", 10, 520), t(3, "X", "SELL", "2025-08-01", 5, 600)], events);
    expect(l.open[0]!.shares).toBe(25);
    expect(l.open[0]!.averageCost).toBeCloseTo((20 * 500 + 10 * 520) / 30, 9);
    expect(l.trades[0]).toMatchObject({ quantity: 20, price: 500, enteredQuantity: 10, enteredPrice: 1000 });
  });
});

describe("valueHistory", () => {
  const calendar = ["2025-01-02", "2025-01-03", "2025-01-06", "2025-01-07", "2025-01-08"];
  const closes = new Map([
    ["A", [{ date: "2025-01-02", close: 100 }, { date: "2025-01-03", close: 104 }, { date: "2025-01-06", close: 110 }, { date: "2025-01-08", close: 90 }]],
    ["B", [{ date: "2025-01-06", close: 50 }, { date: "2025-01-07", close: 55 }, { date: "2025-01-08", close: 60 }]],
  ]);

  it("values cash plus holdings at each close from the first trade", () => {
    const l = buildLedger([
      t(1, "A", "BUY", "2025-01-03", 10, 102, 5),
      t(2, "B", "BUY", "2025-01-04", 20, 49), // a Saturday: counts from Monday's session
      t(3, "A", "SELL", "2025-01-07", 4, 108, 2),
    ]);
    const v = valueHistory(l.trades, closes, calendar, 10_000);
    expect(v.map((p) => p.date)).toEqual(calendar.slice(1));
    const cash3 = 10_000 - 1020 - 5;
    expect(v[0]).toMatchObject({ date: "2025-01-03", holdings: 1040, cash: cash3, value: cash3 + 1040 });
    expect(v[1]).toMatchObject({ date: "2025-01-06", holdings: 10 * 110 + 20 * 50, cash: cash3 - 980 });
    // No close for A on the 7th: its last close (110) carries.
    const cash7 = cash3 - 980 + 4 * 108 - 2;
    expect(v[2]).toMatchObject({ date: "2025-01-07", holdings: 6 * 110 + 20 * 55, cash: cash7 });
    expect(v[3]).toMatchObject({ date: "2025-01-08", holdings: 6 * 90 + 20 * 60, value: cash7 + 6 * 90 + 20 * 60 });
  });

  it("uses the trade price until a stock's first stored close", () => {
    const l = buildLedger([t(1, "B", "BUY", "2025-01-02", 10, 45)]);
    const v = valueHistory(l.trades, closes, calendar, 1000);
    expect(v[0]).toMatchObject({ date: "2025-01-02", holdings: 450, cash: 550, value: 1000 });
    expect(v[2]!.holdings).toBe(500);
  });

  it("is empty without trades or sessions after them", () => {
    expect(valueHistory([], closes, calendar, 1000)).toEqual([]);
    expect(valueHistory(buildLedger([t(1, "A", "BUY", "2025-02-01", 1, 100)]).trades, closes, calendar, 1000)).toEqual([]);
  });
});

describe("concentration", () => {
  it("measures the largest holdings and the effective number of holdings", () => {
    const c = concentration([50, 30, 20]);
    expect(c.topPct).toBeCloseTo(50, 9);
    expect(c.top5Pct).toBeCloseTo(100, 9);
    expect(c.effectiveHoldings).toBeCloseTo(1 / (0.25 + 0.09 + 0.04), 9);
    expect(concentration([10, 10, 10, 10]).effectiveHoldings).toBeCloseTo(4, 9);
    expect(concentration([])).toEqual({ topPct: null, top5Pct: null, effectiveHoldings: null });
  });
});
