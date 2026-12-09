import { describe, expect, it } from "vitest";
import { industrialBalanceSheet, industrialCashFlow, industrialPnl, resultsFiling, scaled, xbrlInstance } from "./__fixtures__.js";
import { layoutOf, readResultsFiling, UnsupportedFilingError } from "./results.js";
import { factNumber, parseXbrl, XbrlParseError } from "./xbrl.js";

const URL_INDAS = "https://nsearchives.nseindia.in/corporate/xbrl/INDAS_1_2_TEST.xml";
const URL_BANK = "https://nsearchives.nseindia.in/corporate/xbrl/INTEGRATED_FILING_BANKING_1_TEST_WEB.xml";
const URL_NBFC = "https://nsearchives.nseindia.in/corporate/xbrl/NBFC_INDAS_1_TEST.xml";

/** A fourth-quarter filing of a March-year company: the quarter, the year, the balance sheet and the year's cash flow. */
const q4 = (over: Partial<Parameters<typeof resultsFiling>[0]> = {}) =>
  resultsFiling({
    symbol: "TESTCO", fyStart: "2025-04-01", fyEnd: "2026-03-31", quarter: ["2026-01-01", "2026-03-31"], ytd: ["2025-04-01", "2026-03-31"],
    pnl: industrialPnl(1), ytdPnl: { ...scaled(industrialPnl(1), 4), ...industrialCashFlow(1) }, bs: industrialBalanceSheet(1),
    eps: 14.31, ytdEps: 57.24, faceValue: 10, shares: 50_000_000, audited: true, ...over,
  });

describe("XBRL reader", () => {
  it("reads contexts, units and facts by local name, with entities, CDATA, comments and nil", () => {
    const xml = xbrlInstance(
      [{ id: "OneD", start: "2026-01-01", end: "2026-03-31" }, { id: "OneI", instant: "2026-03-31" }, { id: "Seg", start: "2026-01-01", end: "2026-03-31", dims: { SegmentsAxis: "RetailMember" } }],
      [
        { name: "NameOfTheCompany", ctx: "OneD", value: "Bharat & Sons <India>" },
        { name: "RevenueFromOperations", ctx: "OneD", value: "1,234.5", unit: "INR", decimals: "-5" },
        { name: "Assets", ctx: "OneI", value: 99, unit: null },
        { name: "OtherIncome", ctx: "OneD", value: "", nil: true, unit: "INR" },
        { name: "SegmentRevenue", ctx: "Seg", value: 7, unit: "INR" },
      ],
      "in-capmkt",
    ).replace("</xbrli:xbrl>", "<in-capmkt:Notes contextRef=\"OneD\"><![CDATA[a < b]]></in-capmkt:Notes><?pi x?></xbrli:xbrl>");
    const inst = parseXbrl(xml);
    expect(inst.contexts.get("OneD")).toMatchObject({ start: "2026-01-01", end: "2026-03-31", instant: null, dims: {} });
    expect(inst.contexts.get("OneI")?.instant).toBe("2026-03-31");
    expect(inst.contexts.get("Seg")?.dims).toEqual({ SegmentsAxis: "RetailMember" });
    expect(inst.units.get("INRPerShare")).toBe("iso4217:INR/xbrli:shares");
    const byName = new Map(inst.facts.map((f) => [f.name, f]));
    expect(byName.get("NameOfTheCompany")?.value).toBe("Bharat & Sons <India>");
    expect(byName.get("RevenueFromOperations")).toMatchObject({ prefix: "in-capmkt", unitRef: "INR", decimals: "-5" });
    expect(factNumber(byName.get("RevenueFromOperations")!)).toBe(1234.5);
    expect(factNumber(byName.get("OtherIncome")!)).toBeNull();
    expect(byName.get("OtherIncome")?.nil).toBe(true);
    expect(byName.get("Notes")?.value).toBe("a < b");
    expect(factNumber({ value: "1.5e3", nil: false })).toBe(1500);
    expect(factNumber({ value: "NA", nil: false })).toBeNull();
  });

  it("refuses what is not an XBRL instance", () => {
    expect(() => parseXbrl("<html><body>Access denied</body></html>")).toThrow(XbrlParseError);
    expect(() => parseXbrl("<xbrli:xbrl><a></b></xbrli:xbrl>")).toThrow(XbrlParseError);
  });
});

describe("results filings", () => {
  it("maps a fourth-quarter industrial filing: quarter, year, balance sheet and cash flow, in ₹ crore", () => {
    const r = readResultsFiling(q4(), URL_INDAS);
    expect(r).toMatchObject({ symbol: "TESTCO", layout: "INDUSTRIAL", basis: "CONSOLIDATED", audited: true, fiscalYearStart: "2025-04-01", fiscalYearEnd: "2026-03-31", faceValue: 10, shares: 50_000_000 });
    expect(r.issues).toEqual([]);
    const q = r.current!;
    expect([q.start, q.end, q.months]).toEqual(["2026-01-01", "2026-03-31", 3]);
    // operating costs exclude depreciation and finance costs; operating profit is before other income
    expect(q.values).toMatchObject({ revenue: 1000, expenses: 800, operatingProfit: 200, depreciation: 30, interest: 10, otherIncome: 15, pbt: 175, tax: 43.75, eps: 14.31, materialCost: 600, employeeCost: 80 });
    // profit: the owners' share (behind EPS); the total is kept
    expect(q.values.pat).toBeCloseTo(131.25 * 0.98, 4);
    expect(q.patTotal).toBeCloseTo(131.25, 4);
    const y = r.yearToDate!;
    expect([y.start, y.end, y.months]).toEqual(["2025-04-01", "2026-03-31", 12]);
    expect(y.values).toMatchObject({ revenue: 4000, pbt: 700, eps: 57.24, cfo: 420, taxPaid: -90, cfi: -200, fixedAssetsPurchased: -180, fixedAssetsSold: 5, cff: -150, dividendsPaid: -60, interestPaid: -40, netCashFlow: 70 });
    expect(q.values.cfo).toBeUndefined(); // the cash flow belongs to the year to date
    expect(r.balanceSheet?.date).toBe("2026-03-31");
    expect(r.balanceSheet?.values).toMatchObject({
      totalAssets: 2400, totalLiabilities: 2400, equityCapital: 50, longTermBorrowings: 150, shortTermBorrowings: 100, leaseLiabilities: 20,
      totalBorrowings: 270, cash: 200, ppe: 900, cwip: 100, fixedAssets: 1000, inventories: 500, receivables: 400, investments: 300, tradePayables: 380,
    });
    expect(r.balanceSheet!.values.reserves).toBe(2400 - 850 - 50);
  });

  it("reads the period from the filing's own date facts when a context's dates are wrong", () => {
    const r = readResultsFiling(q4({ wrongYtdContextDates: true }), URL_INDAS);
    expect([r.yearToDate!.start, r.yearToDate!.months, r.yearToDate!.values.revenue]).toEqual(["2025-04-01", 12, 4000]);
    expect([r.current!.start, r.current!.months]).toEqual(["2026-01-01", 3]);
  });

  it("reads main contexts that the file names but does not write (NSE's results files of 2018 to 2023)", () => {
    const written = readResultsFiling(q4(), URL_INDAS);
    const unwritten = readResultsFiling(q4({ unwrittenMainContexts: true }), URL_INDAS);
    expect(unwritten).toEqual(written);
    // without their own start dates: the quarter ends on the reporting date, the year to date starts with the year
    const undated = readResultsFiling(q4({ unwrittenMainContexts: true, noPeriodStartFacts: true }), URL_INDAS);
    expect([undated.current!.start, undated.current!.months, undated.yearToDate!.start, undated.yearToDate!.months]).toEqual(["2026-01-01", 3, "2025-04-01", 12]);
    expect(undated.yearToDate!.values.revenue).toBe(4000);
    expect(undated.balanceSheet?.date).toBe("2026-03-31");
    // a bank's half-year filing, as filed in 2023
    const bank = readResultsFiling(resultsFiling({
      symbol: "TESTBANK", basis: "Standalone", fyStart: "2023-04-01", fyEnd: "2024-03-31", quarter: ["2023-07-01", "2023-09-30"], ytd: ["2023-04-01", "2023-09-30"],
      pnl: { InterestEarned: 5000, ProfitLossForThePeriod: 900 }, ytdPnl: { InterestEarned: 9800, ProfitLossForThePeriod: 1750 },
      eps: 6, faceValue: 1, shares: 1_500_000_000, ratios: { CET1Ratio: 0.1612, PercentageOfGrossNpa: 0.0185, PercentageOfNpa: 0.0042 },
      unwrittenMainContexts: true, noPeriodStartFacts: true,
    }), URL_BANK);
    expect([bank.symbol, bank.basis, bank.current!.start, bank.current!.values.pat, bank.yearToDate!.start, bank.yearToDate!.months, bank.yearToDate!.values.pat]).toEqual(["TESTBANK", "STANDALONE", "2023-07-01", 900, "2023-04-01", 6, 1750]);
    expect(bank.lender).toMatchObject({ gnpaPct: 1.85, nnpaPct: 0.42, cet1Pct: 16.12 });
    // a context named otherwise is still not read when the file does not write it
    const other = xbrlInstance([], [{ name: "DateOfEndOfReportingPeriod", ctx: "SevenD", value: "2026-03-31" }, { name: "RevenueFromOperations", ctx: "SevenD", value: 1e9, unit: "INR" }]);
    expect(() => readResultsFiling(other, URL_INDAS)).toThrow(UnsupportedFilingError);
  });

  it("reads the integrated filing's taxonomy the same way", () => {
    const old = readResultsFiling(q4(), URL_INDAS);
    const integrated = readResultsFiling(q4({ prefix: "in-capmkt" }), URL_INDAS.replace("INDAS_", "INTEGRATED_FILING_INDAS_"));
    expect(integrated.current).toEqual(old.current);
    expect(integrated.balanceSheet).toEqual(old.balanceSheet);
  });

  it("flags amounts filed in the wrong unit, and figures that do not add up", () => {
    // lakhs typed as rupees: profit ÷ EPS implies 1% of the paid-up shares
    expect(readResultsFiling(q4({ rupeesPerCrore: 1e5 }), URL_INDAS).issues.map((i) => [i.code, i.severity])).toContainEqual(["UNIT_MISMATCH", "ERROR"]);
    const pnl = { ...industrialPnl(1), ProfitBeforeTax: 250 };
    const bs = { ...industrialBalanceSheet(1), EquityAndLiabilities: 2500 };
    const codes = readResultsFiling(q4({ pnl, bs }), URL_INDAS).issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["PNL_IDENTITY", "BALANCE_SHEET_IDENTITY"]));
  });

  it("leaves out a share count that the filing contradicts, and keeps its figures", () => {
    const codes = (r: ReturnType<typeof readResultsFiling>) => r.issues.map((i) => [i.code, i.severity]);
    // a figure typed as the face value: not a round amount, and about 200 times off profit ÷ EPS
    const typedAsFace = readResultsFiling(q4({ faceValue: 1234.56, paidUpAsFiled: 500_000_000 }), URL_INDAS);
    expect([typedAsFace.shares, codes(typedAsFace)]).toEqual([null, [["SHARE_COUNT_UNCLEAR", "WARNING"]]]);
    expect(typedAsFace.current!.values.revenue).toBe(1000);
    // a paid-up value off by a stray scale: no listed company has 10^14 shares
    const stray = readResultsFiling(q4({ paidUpAsFiled: 5e15 }), URL_INDAS);
    expect([stray.shares, codes(stray)]).toEqual([null, [["SHARE_COUNT_UNCLEAR", "WARNING"]]]);
    // an EPS that profit ÷ shares misses by a few times (restated for a later bonus issue, say)
    const restated = readResultsFiling(q4({ eps: 5 }), URL_INDAS);
    expect([restated.shares, codes(restated)]).toEqual([null, [["SHARE_COUNT_UNCLEAR", "WARNING"]]]);
    // EPS below zero on a profit (distributions on perpetual securities): no unit can do that, the count stays
    const perpetual = readResultsFiling(q4({ eps: -0.83 }), URL_INDAS);
    expect([perpetual.shares, perpetual.issues]).toEqual([50_000_000, []]);
  });

  it("maps a bank's results and converts its ratios (filed as fractions) to percent", () => {
    const xml = resultsFiling({
      symbol: "TESTBANK", basis: "Standalone", prefix: "in-capmkt", fyStart: "2026-04-01", fyEnd: "2027-03-31", quarter: ["2026-07-01", "2026-09-30"], ytd: ["2026-04-01", "2026-09-30"],
      pnl: {
        InterestEarned: 5000, InterestExpended: 3000, OtherIncome: 600, OperatingExpenses: 1100, ProvisionsOtherThanTaxAndContingencies: 300,
        ProfitLossFromOrdinaryActivitiesBeforeTax: 1200, TaxExpense: 300, ProfitLossForThePeriod: 900,
      },
      ytdPnl: { InterestEarned: 9800, ProfitLossForThePeriod: 1750 },
      bs: { Capital: 150, ReservesAndSurplus: 9850, Deposits: 80_000, Borrowings: 10_000, OtherLiabilitiesAndProvisions: 2000, CapitalAndLiabilities: 102_000, CashAndBalancesWithReserveBankOfIndia: 4000, BalancesWithBanksAndMoneyAtCallAndShortNotice: 1000, Investments: 25_000, Advances: 68_000, FixedAssets: 1000, OtherAssets: 3000, Assets: 102_000 },
      eps: 6, faceValue: 1, shares: 1_500_000_000,
      ratios: { CET1Ratio: 0.1612, AdditionalTier1Ratio: 0.011, PercentageOfGrossNpa: 0.0185, PercentageOfNpa: 0.0042, ReturnOnAssets: 0.0045 },
    });
    const r = readResultsFiling(xml, URL_BANK);
    expect(r.layout).toBe("BANK");
    expect(r.current!.values).toMatchObject({ revenue: 5000, interestExpended: 3000, expenses: 1400, financingProfit: 600, otherIncome: 600, pbt: 1200, tax: 300, pat: 900, eps: 6 });
    expect(r.balanceSheet!.values).toMatchObject({ equityCapital: 150, reserves: 9850, deposits: 80_000, totalBorrowings: 10_000, cash: 5000, advances: 68_000, totalAssets: 102_000 });
    expect(r.lender).toEqual({ gnpaPct: 1.85, nnpaPct: 0.42, cet1Pct: 16.12, tier1Pct: 17.22, carPct: null });
    expect(r.issues).toEqual([]);
  });

  it("leaves out bank ratios that are zero (consolidated results) or implausible as filed", () => {
    const bank = (ratios: Record<string, number>) =>
      readResultsFiling(resultsFiling({
        symbol: "TESTBANK", fyStart: "2023-04-01", fyEnd: "2024-03-31", quarter: ["2024-01-01", "2024-03-31"], pnl: { InterestEarned: 5000, ProfitLossForThePeriod: 900 },
        eps: 6, faceValue: 1, shares: 1_500_000_000, ratios,
      }), URL_BANK);
    expect(bank({ CET1Ratio: 0, PercentageOfGrossNpa: 0, PercentageOfNpa: 0 }).lender).toBeNull();
    // the scale typed wrong (CET1 of 0.12%: a bank cannot operate there)
    const wrong = bank({ CET1Ratio: 0.0012, PercentageOfGrossNpa: 0.0002, PercentageOfNpa: 0.0001 });
    expect(wrong.lender).toBeNull();
    expect(wrong.issues.map((i) => i.code)).toEqual(["LENDER_RATIO_SCALE"]);
    // net above gross cannot be right either
    expect(bank({ CET1Ratio: 0.14, PercentageOfGrossNpa: 0.01, PercentageOfNpa: 0.02 }).lender).toBeNull();
  });

  it("maps an NBFC's lines (finance costs are its interest expended)", () => {
    const xml = resultsFiling({
      symbol: "TESTFIN", fyStart: "2025-04-01", fyEnd: "2026-03-31", quarter: ["2026-01-01", "2026-03-31"], ytd: ["2025-04-01", "2026-03-31"],
      pnl: { RevenueFromOperations: 2000, OtherIncome: 5, FinanceCosts: 800, ImpairmentOnFinancialInstruments: 150, EmployeeBenefitExpense: 200, DepreciationDepletionAndAmortisationExpense: 20, OtherExpenses: 130, Expenses: 1300, ProfitBeforeTax: 705, TaxExpense: 180, ProfitLossForPeriod: 525 },
      ytdPnl: { RevenueFromOperations: 7600 },
      bs: { Loans: 60_000, DebtSecurities: 20_000, BorrowingsOtherThanDebtSecurities: 25_000, SubordinatedLiabilities: 2000, Deposits: 5000, EquityShareCapital: 120, OtherEquity: 14_880, Assets: 70_000, EquityAndLiabilities: 70_000 },
      eps: 8.75, faceValue: 2, shares: 600_000_000,
    });
    const r = readResultsFiling(xml, URL_NBFC);
    expect(r.layout).toBe("NBFC");
    expect(r.current!.values).toMatchObject({ revenue: 2000, interestExpended: 800, expenses: 480, financingProfit: 720, depreciation: 20, pat: 525 });
    expect(r.current!.values.operatingProfit).toBeUndefined();
    expect(r.balanceSheet!.values).toMatchObject({ advances: 60_000, totalBorrowings: 47_000, deposits: 5000 });
  });

  it("tells layouts by file name, else by the lines filed", () => {
    expect(layoutOf("https://x.nseindia.com/a/BANKING_1.xml")).toBe("BANK");
    expect(layoutOf("https://x.nseindia.com/a/INTEGRATED_FILING_NBFC_INDAS_1.xml")).toBe("NBFC");
    expect(layoutOf("https://x.nseindia.com/a/INDAS_1.xml")).toBe("INDUSTRIAL");
    const inst = parseXbrl(xbrlInstance([{ id: "OneD", start: "2026-01-01", end: "2026-03-31" }], [
      { name: "InterestExpended", ctx: "OneD", value: 1, unit: "INR" }, { name: "Advances", ctx: "OneD", value: 1, unit: "INR" },
    ]));
    expect(layoutOf("https://x.nseindia.com/a/1.xml", inst)).toBe("BANK");
  });

  it("refuses a filing with no figures for its reporting period", () => {
    const xml = xbrlInstance([{ id: "OneD", start: "2026-01-01", end: "2026-03-31" }], [{ name: "Symbol", ctx: "OneD", value: "TESTCO" }]);
    expect(() => readResultsFiling(xml, URL_INDAS)).toThrow(UnsupportedFilingError);
  });
});
