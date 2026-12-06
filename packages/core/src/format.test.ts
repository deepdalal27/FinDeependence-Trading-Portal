import { describe, expect, it } from "vitest";
import { formatCrore, formatInr, formatPct } from "./format.js";

describe("INR formatting", () => {
  it("uses lakh/crore grouping", () => {
    expect(formatInr(12345678.9)).toBe("₹1,23,45,678.90");
    expect(formatCrore(110757)).toBe("₹1,10,757 Cr");
  });
  it("shows missing values as an em dash, never as zero", () => {
    expect(formatInr(null)).toBe("—");
    expect(formatPct(undefined)).toBe("—");
    expect(formatInr(Number.NaN)).toBe("—");
  });
  it("signs percentages", () => {
    expect(formatPct(1.234)).toBe("+1.23%");
    expect(formatPct(-0.0123, 2, true)).toBe("-1.23%");
    expect(formatPct(0)).toBe("0.00%");
  });
});
