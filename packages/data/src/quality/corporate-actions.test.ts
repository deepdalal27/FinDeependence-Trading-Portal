import type { CorporateAction, DailyBar } from "@fd/core";
import { describe, expect, it } from "vitest";
import { adjustForCorporateActions, adjustPriceBars, isPriceScalingAction, parseCorporateActionFactor } from "./corporate-actions.js";

const prov = { source: "NSE_BHAVCOPY_MCP" as const, tool: "t", retrievedAt: "2026-12-06T00:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
const bar = (date: string, close: number, volume = 1000): DailyBar => ({
  symbol: "X", series: "EQ", date, open: close, high: close, low: close, close, prevClose: null, last: close,
  volume, tradedValue: close * volume, vwap: close, deliveryQty: null, provenance: prov,
});
const ca = (exDate: string, actionType: CorporateAction["actionType"], f: number): CorporateAction => ({
  symbol: "X", exDate, actionType, purpose: actionType, adjustmentFactor: f, provenance: prov,
});

describe("parseCorporateActionFactor", () => {
  it.each([
    ["Bonus 1:1", 0.5],
    ["Bonus 3:2", 0.4],
    ["Bonus 1:2", 2 / 3],
    ["Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per Share", 0.2],
    ["Face Value Split (Sub-Division) - From Rs 5/- Per Share To Re 1/- Per Share", 0.2],
    ["Dividend - Rs 8 Per Share", null],
  ])("%s → %s", (purpose, expected) => {
    const got = parseCorporateActionFactor(purpose);
    if (expected == null) expect(got).toBeNull();
    else expect(got).toBeCloseTo(expected, 10);
  });
});

describe("adjustForCorporateActions", () => {
  it("scales pre-ex-date prices and volumes cumulatively and ignores dividends", () => {
    const bars = [bar("2024-01-01", 400), bar("2024-06-01", 200), bar("2025-01-01", 100)];
    const actions = [ca("2024-03-01", "SPLIT", 0.5), ca("2024-09-01", "BONUS", 0.5), ca("2024-07-01", "DIVIDEND", 1)];
    const adj = adjustForCorporateActions(bars, actions);
    expect(adj.map((b) => b.close)).toEqual([100, 100, 100]);
    expect(adj.map((b) => b.adjFactor)).toEqual([0.25, 0.5, 1]);
    expect(adj[0]!.volume).toBe(4000);
    expect(adj[2]).toMatchObject({ close: 100, volume: 1000 });
  });

  it("does not adjust a bar dated on the ex-date itself", () => {
    const adj = adjustForCorporateActions([bar("2025-08-25", 1964.1), bar("2025-08-26", 973.4)], [ca("2025-08-26", "BONUS", 0.5)]);
    expect(adj[0]!.close).toBeCloseTo(982.05, 6);
    expect(adj[1]!.close).toBe(973.4);
  });
});

describe("adjustPriceBars (lean bars)", () => {
  it("matches adjustForCorporateActions on prices, volume and factor, whatever order the actions come in", () => {
    const bars = [bar("2024-01-01", 400), bar("2024-03-01", 210), bar("2024-06-01", 200), bar("2024-09-01", 101), bar("2025-01-01", 100)];
    const actions = [ca("2024-09-01", "BONUS", 0.5), ca("2024-03-01", "SPLIT", 0.5), ca("2024-07-01", "DIVIDEND", 1)];
    const full = adjustForCorporateActions(bars, actions);
    const lean = adjustPriceBars(bars.map(({ date, open, high, low, close, volume }) => ({ date, open, high, low, close, volume })), actions.filter(isPriceScalingAction));
    expect(lean.map((b) => [b.date, b.close, b.volume, b.adjFactor])).toEqual(full.map((b) => [b.date, b.close, b.volume, b.adjFactor]));
    expect(lean.map((b) => b.adjFactor)).toEqual([0.25, 0.5, 0.5, 1, 1]);
  });
});
