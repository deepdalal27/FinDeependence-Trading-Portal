import { describe, expect, it } from "vitest";
import { dividendAmount, dividendsLastYear } from "./corporate-actions";
import type { CorporateActionRow } from "./server/queries";

const div = (exDate: string, purpose: string): CorporateActionRow => ({ exDate, purpose, actionType: "DIVIDEND", adjustmentFactor: 1 });

describe("dividends", () => {
  it("reads one stated amount, and nothing when the wording has none or several", () => {
    expect(dividendAmount("Dividend - Rs 2 Per Share")).toBe(2);
    expect(dividendAmount("Interim Dividend - Rs 12.50 Per Share")).toBe(12.5);
    expect(dividendAmount("Interim Dividend - Re 1 Per Share")).toBe(1);
    expect(dividendAmount("Dividend Rs 2 And Special Dividend Rs 5 Per Share")).toBeNull();
    expect(dividendAmount("Dividend")).toBeNull();
  });

  it("adds up the year to the date, and says nothing when an amount is missing", () => {
    const a = [div("2025-12-01", "Dividend - Rs 9 Per Share"), div("2026-02-01", "Dividend - Rs 4 Per Share"), div("2026-11-01", "Dividend - Rs 6.50 Per Share"), div("2027-01-05", "Dividend - Rs 3 Per Share")];
    expect(dividendsLastYear(a, "2026-12-23")).toEqual({ total: 10.5, count: 2 });
    expect(dividendsLastYear([...a, div("2026-06-01", "Final Dividend")], "2026-12-23")).toBeNull();
    expect(dividendsLastYear([], "2026-12-23")).toBeNull();
  });
});
