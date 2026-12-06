import { describe, expect, it } from "vitest";
import { POLYCAB_FINANCIALS, SENSEX_PRICE_HISTORY } from "../__fixtures__/stockscans.js";
import { parseNumberCell } from "./markdown.js";
import { parseFinancialsMarkdown, parsePriceHistoryCsv } from "./provider.js";

const prov = { source: "STOCKSCANS_MCP" as const, tool: "getFinancials", retrievedAt: "2026-12-06T00:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };

describe("parseNumberCell", () => {
  it.each([
    ["12,204", 12204],
    ["+38.8%", 38.8],
    ["-289", -289],
    ["₹110,757 Cr", 110757],
    ["**₹110,757 Cr**", 110757],
    ["7,349.00", 7349],
  ])("%s → %s", (cell, n) => expect(parseNumberCell(cell)).toBe(n));
  it.each(["—", "-", "", "NA", "n/a", "3.8% below (7,636.25)"])("%s → null (never 0)", (cell) =>
    expect(parseNumberCell(cell)).toBeNull(),
  );
});

describe("StockScans financials parser", () => {
  const f = parseFinancialsMarkdown(POLYCAB_FINANCIALS, prov);
  it("resolves the company", () => {
    expect(f).toMatchObject({ companyName: "Polycab India Ltd", companyKey: "26603", ticker: "POLYCAB" });
  });
  it("parses P&L, balance sheet and cash flow tables", () => {
    expect(f.pnl).toHaveLength(6);
    expect(f.pnl[0]).toEqual({ period: "FY22", revenueCr: 12204, revenueGrowthPct: 38.8, ebitdaCr: 1265, opmPct: 10.4, otherIncomeCr: 87, patCr: 845, npmPct: 6.9, eps: 60.87 });
    expect(f.balanceSheet[0]).toMatchObject({ period: "FY22", netDebtCr: -289, debtToEquity: 0.02, rocePct: 20.3 });
    expect(f.cashFlow.find((r) => r.period === "FY26")).toMatchObject({ ocfCr: 3811, fcfCr: 2340, ocfToPatPct: 140.7 });
  });
  it("keeps unpublished TTM cash flow as null", () => {
    expect(f.cashFlow.find((r) => r.period === "TTM")).toMatchObject({ ocfCr: null, fcfCr: null });
  });
});

describe("StockScans price history CSV", () => {
  it("parses candles and keeps blank index volume as null", () => {
    const c = parsePriceHistoryCsv(SENSEX_PRICE_HISTORY);
    expect(c).toHaveLength(3);
    expect(c[2]).toEqual({ date: "2026-12-04", open: 83683.07, high: 84178.36, low: 82962.25, close: 83796.94, volume: null });
  });
});
