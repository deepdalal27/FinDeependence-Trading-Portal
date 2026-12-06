/**
 * Cross-check against a second, unrelated implementation: StockScans' own RSI, MACD, ATR and Bollinger values
 * (TradingView conventions) for 260 real POLYCAB sessions. StockScans computed theirs with history before the
 * first row, while ours start cold at row 0; seeding differences fade geometrically, so after 200 sessions they
 * are far below the 0.01 rounding of the published values. The last 60 sessions are compared.
 */
import { describe, expect, it } from "vitest";
import { loadPolycab, type StockScansRow } from "./__fixtures__/load.js";
import { rsi } from "./momentum.js";
import { macd } from "./trend.js";
import { atr, bollinger } from "./volatility.js";

const rows = loadPolycab();
const [h, l, c] = [rows.map((r) => r.high), rows.map((r) => r.low), rows.map((r) => r.close)];
const m = macd(c, 12, 26, 9);
const bb = bollinger(c, 20, 2);
const ours: Partial<Record<keyof StockScansRow, Array<number | null>>> = {
  rsi14: rsi(c, 14), macd: m.macd, macdSignal: m.signal, macdHist: m.histogram, atr14: atr(h, l, c, 14),
  bb20Upper: bb.upper, bb20Middle: bb.middle, bb20Lower: bb.lower,
};

/** Published values are rounded to 0.01, so ±0.005 is rounding; allow 0.011 for a rounded difference of two rounded numbers. */
const TOL = 0.011;
const TAIL = 60;

describe("agrees with StockScans' published indicators on 260 real POLYCAB sessions (last 60 compared)", () => {
  it("has the full fixture", () => {
    expect(rows).toHaveLength(260);
    expect(rows[0]!.date).toBe("2025-11-18");
  });
  it.each(Object.keys(ours) as Array<keyof StockScansRow>)("%s within 0.01", (key) => {
    const series = ours[key]!;
    const worst = rows.slice(-TAIL).reduce((max, r, j) => {
      const v = series[rows.length - TAIL + j];
      expect(v, `${key} missing on ${r.date}`).not.toBeNull();
      return Math.max(max, Math.abs((v as number) - (r[key] as number)));
    }, 0);
    expect(worst).toBeLessThanOrEqual(TOL);
  });
});
