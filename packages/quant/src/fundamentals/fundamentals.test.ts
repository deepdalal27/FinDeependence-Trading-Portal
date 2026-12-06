/**
 * The fundamental engine on real StockScans responses. Expected values are independent hand calculations from
 * the recorded tables (see docs/FUNDAMENTALS.md), and where StockScans prints the same ratio, its value too.
 */
import { describe, expect, it } from "vitest";
import { polycabBundle, realBundle } from "./__fixtures__.js";
import { analyzeFundamentals, type FundamentalReport } from "./report.js";
import { roce, roe } from "./returns.js";
import { buildView, yearsBack } from "./view.js";

const v = (r: FundamentalReport, key: string) => {
  const m = r.metrics[key];
  if (!m) throw new Error(`no metric ${key}`);
  return m.value;
};

describe("Polycab (industrial, consolidated, net cash)", () => {
  const r = analyzeFundamentals(polycabBundle(), { price: { close: 7349, date: "2026-12-04" }, corporateActions: [] });

  it("is analysable, from FY26 and the trailing four quarters", () => {
    expect(r).toMatchObject({ status: "OK", layout: "INDUSTRIAL", basis: "CONSOLIDATED", latestFiscalYear: "FY26", latestQuarter: "Q2 FY27", sector: "Cables", industry: "Cables Power" });
    expect(r.trailing).toEqual({ label: "TTM to Q2 FY27", source: "quarters" });
  });

  it("growth: fiscal-year CAGRs, trailing and quarterly growth", () => {
    expect(v(r, "revenueCagr3y")).toBeCloseTo(26.9786, 3);
    expect(v(r, "revenueCagr5y")).toBeCloseTo(26.8569, 3);
    expect(v(r, "ebitdaCagr5y")).toBeCloseTo(29.2407, 3);
    expect(v(r, "patCagr3y")).toBeCloseTo(28.3079, 3);
    expect(v(r, "epsCagr3y")).toBeCloseTo(27.8606, 3);
    expect(v(r, "epsCagr5y")).toBeCloseTo(24.5633, 3);
    expect(v(r, "revenueCagr10y")).toBeNull();
    expect(r.metrics.revenueCagr10y!.reason).toMatch(/10 years before/);
    // StockScans prints TTM revenue growth 40.7%, quarter YoY revenue 52.8% and PAT 42.9%.
    expect(v(r, "revenueGrowthTtm")).toBeCloseTo(40.7156, 3);
    expect(v(r, "revenueGrowthQuarterYoy")).toBeCloseTo(52.8331, 3);
    expect(v(r, "patGrowthQuarterYoy")).toBeCloseTo(42.8571, 3);
    expect(v(r, "revenueUpYears5y")).toBe(5);
  });

  it("profitability and returns agree with StockScans' own figures", () => {
    expect(v(r, "grossMarginPct")).toBeCloseTo(22.078, 3); // GPM % printed: 22.1
    expect(v(r, "ebitdaMarginPct")).toBeCloseTo(13.869, 3); // OPM % printed: 13.9
    expect(v(r, "roePct")).toBeCloseTo(24.8042, 3);
    expect(v(r, "rocePct")).toBeCloseTo(34.6249, 3); // getRatios ROCE: 34.6%
    expect(v(r, "roicPct")).toBeCloseTo(26.3166, 3);
    const view = buildView(polycabBundle());
    const fy26 = yearsBack(view, 0)!;
    const fy22 = yearsBack(view, 4)!;
    // Closing-balance basis reproduces getFinancials' printed ROCE / ROE: FY26 31.5% / 22.6%, FY22 20.3% / 15.2%.
    expect(roce(fy26, null, "closing")).toBeCloseTo(31.4955, 3);
    expect(roe(fy26, null, "closing")).toBeCloseTo(22.5535, 3);
    expect(roce(fy22, null, "closing")).toBeCloseTo(20.3356, 3);
    expect(roe(fy22, null, "closing")).toBeCloseTo(15.2445, 3);
  });

  it("balance-sheet health, cash flow and working capital", () => {
    expect(v(r, "debtToEquity")).toBeCloseTo(0.019655, 5);
    expect(v(r, "netDebtCr")).toBe(-646);
    expect(v(r, "netDebtToEbitda")).toBeCloseTo(-0.16126, 4);
    expect(v(r, "interestCoverage")).toBeCloseTo(15.8683, 3); // getRatios: 15.87
    expect(v(r, "currentRatio")).toBeCloseTo(1.8403, 3);
    expect(v(r, "fcfCr")).toBeCloseTo(2340.87, 2); // Free Cash Flow printed: 2,340
    expect(v(r, "cfoToPat3yPct")).toBeCloseTo(105.4751, 3);
    expect(v(r, "receivableDays")).toBeCloseTo(47.4889, 3);
    expect(v(r, "inventoryDays")).toBeCloseTo(90.1675, 3);
    expect(v(r, "payableDays")).toBeCloseTo(98.341, 3);
    expect(v(r, "roceMedian5y")).toBeCloseTo(31.2347, 3);
    expect(v(r, "roceMin5y")).toBeCloseTo(21.5258, 3);
    expect(v(r, "revenueDownYears")).toBe(1);
  });

  it("ownership: holdings, one-year changes, pledge and dilution", () => {
    expect(v(r, "promoterPct")).toBe(61.44);
    expect(v(r, "promoterChange1yPp")).toBeCloseTo(-0.08, 6);
    expect(v(r, "fiiChange1yPp")).toBeCloseTo(4.09, 6);
    expect(v(r, "pledgePct")).toBe(0);
    expect(v(r, "shareCountChange2yPct")).toBeCloseTo(0.31526, 4);
  });

  it("valuation at ₹7,349: multiples match the source where definitions agree", () => {
    expect(v(r, "marketCapCr")).toBeCloseTo(110756.8, 1); // getRatios: 1,10,757
    expect(v(r, "pe")).toBeCloseTo(34.9221, 3); // getRatios: 34.92
    expect(v(r, "pb")).toBeCloseTo(9.2244, 3); // book value of FY26 (the source uses a later half-year book)
    expect(v(r, "evToEbitda")).toBeCloseTo(23.5028, 3); // EBITDA = sum of the last four quarters (4,685); the source's TTM column rounds to 4,686
    expect(v(r, "dividendYieldPct")).toBeCloseTo(0.6392, 3); // getRatios: 0.6%
    expect(v(r, "fcfYieldPct")).toBeCloseTo(2.1135, 3); // getValuation: 2.1%
    expect(v(r, "peVsPeersPct")).toBeCloseTo(11.8759, 3); // peer median P/E 31.21, as the source prints
    expect(r.metrics.peCore!.note).toMatch(/no exceptional items/);
  });

  it("raises no red flags for a net-cash, cash-generative company", () => {
    expect(r.redFlags).toEqual([]);
    expect(r.notAssessed.map((n) => n.item)).toContain("Related-party transactions");
  });

  it("runs the DCF with its assumptions on show, and the reverse DCF", () => {
    expect(r.dcf.status).toBe("OK");
    expect(r.dcf.assumptions).toEqual({ discountRatePct: 12, terminalGrowthPct: 5, years: 10, initialGrowthPct: 20, baseFcfCr: expect.closeTo(1212.5067, 3) });
    expect(r.dcf.enterpriseValueCr).toBeCloseTo(32838.63, 1);
    expect(r.dcf.valuePerShare).toBeCloseTo(2221.79, 1);
    expect(r.dcf.terminalValueSharePct).toBeCloseTo(57.385, 2);
    // At the market's EV, the same model needs ~54% initial growth: the price embeds far more than history.
    expect(r.dcf.impliedInitialGrowthPct!).toBeGreaterThan(50);
    expect(r.dcf.disclaimer).toMatch(/not a price target/);
  });

  it("every metric explains itself: a formula always, a reason whenever it is missing", () => {
    for (const m of Object.values(r.metrics)) {
      expect(m.formula.length).toBeGreaterThan(3);
      if (m.value == null) expect(m.reason).toBeTruthy();
      else expect(m.reason).toBeNull();
    }
  });
});

describe("Vodafone Idea (negative equity, one-off gain)", () => {
  const r = analyzeFundamentals(realBundle("IDEA"), { price: { close: 11.94, date: "2026-12-04" }, corporateActions: [] });
  const codes = r.redFlags.map((f) => `${f.code}:${f.severity}`);

  it("flags what matters, most severe first", () => {
    expect(codes).toEqual(expect.arrayContaining(["NEGATIVE_NET_WORTH:CRITICAL", "ONE_OFF_EARNINGS:CRITICAL", "HIGH_LEVERAGE:CRITICAL", "WEAK_INTEREST_COVER:CRITICAL", "DILUTION:CRITICAL", "LOW_CURRENT_RATIO:INFO"]));
    expect(r.redFlags.at(-1)!.severity).toBe("INFO");
    const oneOff = r.redFlags.find((f) => f.code === "ONE_OFF_EARNINGS")!;
    expect(oneOff.facts).toContainEqual({ label: "PBT excluding exceptional items", value: 34548 - 58607, unit: "inr_cr", period: "FY26" });
    expect(oneOff.interpretation).toMatch(/one-off gain/);
  });

  it("refuses ratios that negative equity or one-off profit make meaningless", () => {
    expect(v(r, "roePct")).toBeNull();
    expect(r.metrics.roePct!.reason).toMatch(/negative/);
    expect(v(r, "debtToEquity")).toBeNull();
    expect(v(r, "pb")).toBeNull();
    expect(v(r, "peCore")).toBeNull();
    expect(r.metrics.peCore!.reason).toMatch(/core earnings not positive/);
    expect(r.metrics.pe!.note).toMatch(/exceptional items of ₹58,607 Cr/);
    expect(v(r, "interestCoverage")).toBeCloseTo(-0.11928, 4);
    expect(v(r, "netDebtToEbitda")).toBeCloseTo(9.82987, 4);
    expect(v(r, "shareCountChange2yPct")).toBeCloseTo(116.168, 2);
  });

  it("does not value equity that the model says is worth nothing", () => {
    expect(r.dcf.status).toBe("NOT_APPLICABLE");
    expect(r.dcf.valuePerShare).toBeNull();
    expect(r.dcf.equityValueCr!).toBeLessThan(0);
  });
});

describe("HDFC Bank (lender)", () => {
  const bonus = [{ exDate: "2025-08-26", adjustmentFactor: 0.5, actionType: "BONUS" }];
  const r = analyzeFundamentals(realBundle("HDFCBANK"), { price: { close: 862.1, date: "2026-12-04" }, corporateActions: bonus });

  it("uses lender metrics and skips industrial ones", () => {
    expect(r.layout).toBe("BANK");
    expect(v(r, "roePct")).toBeCloseTo(14.3014, 3);
    expect(v(r, "roaPct")).toBeCloseTo(1.70355, 4);
    expect(v(r, "advancesGrowthYoy")).toBeCloseTo(12.133, 3); // printed: +12.1%
    expect(v(r, "advancesCagr3y")).toBeCloseTo(22.1258, 3);
    expect(v(r, "depositsGrowthYoy")).toBeCloseTo(14.3399, 3);
    expect(v(r, "creditDepositRatioPct")).toBeCloseTo(106.1265, 3);
    expect(v(r, "leverageX")).toBeCloseTo(8.37465, 4);
    for (const k of ["debtToEquity", "interestCoverage", "fcfCr", "rocePct", "evToEbitda", "ebitdaCagr3y"]) expect(r.metrics[k]).toBeUndefined();
    expect(r.dcf.status).toBe("NOT_APPLICABLE");
  });

  it("reads asset quality from the standalone quarterly table", () => {
    expect(v(r, "gnpaPct")).toBe(1.11);
    expect(v(r, "nnpaPct")).toBe(0.37);
    expect(v(r, "carPct")).toBe(18.87);
    expect(v(r, "gnpaChangeYoyPp")).toBeCloseTo(-0.13, 6);
    expect(v(r, "nimChangeYoyPp")).toBeCloseTo(-0.11, 6);
    expect(r.redFlags).toEqual([]);
  });

  it("undoes the 1:1 bonus before measuring dilution, and refuses to guess without corporate actions", () => {
    expect(v(r, "shareCountChange2yPct")).toBeCloseTo(1.58747, 4);
    expect(r.metrics.shareCountChange2yPct!.note).toMatch(/bonus/);
    const blind = analyzeFundamentals(realBundle("HDFCBANK"), { price: { close: 862.1, date: "2026-12-04" } });
    expect(blind.metrics.shareCountChange2yPct!.value).toBeNull();
    expect(blind.metrics.shareCountChange2yPct!.reason).toMatch(/bonus or split/);
  });

  it("values a bank on earnings and book, not enterprise value", () => {
    expect(v(r, "pe")).toBeCloseTo(16.5693, 3); // getRatios: 16.57
    expect(v(r, "marketCapCr")).toBeCloseTo(1330652.9, 0);
    expect(v(r, "pb")).toBeCloseTo(2.27051, 4);
    expect(r.metrics.enterpriseValueCr).toBeUndefined();
  });
});

describe("Bajaj Finance (NBFC) and Castrol (calendar year, standalone)", () => {
  it("NBFC: balance-sheet growth stands in for the loan book, and says so", () => {
    const r = analyzeFundamentals(realBundle("BAJFINANCE"));
    expect(r.layout).toBe("NBFC");
    expect(v(r, "balanceSheetGrowthYoy")).toBeCloseTo((559952 / 466127 - 1) * 100, 6);
    expect(r.metrics.balanceSheetGrowthYoy!.note).toMatch(/total assets stand in/);
    expect(v(r, "gnpaPct")).toBeNull();
    expect(r.metrics.gnpaPct!.reason).toMatch(/not available/);
  });

  it("calendar-year company: three years give no 3-year CAGR, exceptional items are excluded from ROCE", () => {
    const r = analyzeFundamentals(realBundle("CASTROLIND"), { price: { close: 189.65, date: "2026-12-04" }, corporateActions: [] });
    expect(r.basis).toBe("STANDALONE");
    expect(r.latestFiscalYear).toBe("Dec'25");
    expect(v(r, "revenueCagr3y")).toBeNull();
    expect(v(r, "roePct")).toBeCloseTo(45.4545, 3);
    expect(v(r, "rocePct")).toBeCloseTo(60.7561, 3);
    expect(r.metrics.rocePct!.note).toMatch(/excludes exceptional items of -₹22\.5 Cr/);
    expect(r.dcf.status).toBe("INSUFFICIENT_DATA");
  });
});
