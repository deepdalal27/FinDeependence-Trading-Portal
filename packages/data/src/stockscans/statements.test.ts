import { CompanyStatements, type Provenance } from "@fd/core";
import { describe, expect, it } from "vitest";
import { STOCKSCANS_FIXTURES as F } from "../__fixtures__/stockscans/index.js";
import { ProviderResponseError } from "../mcp/types.js";
import { parsePeriodLabel, parseStatementsMarkdown, resolveCompanies } from "./statements.js";

const prov: Provenance = {
  source: "STOCKSCANS_MCP",
  tool: "getFinancialStatements",
  retrievedAt: "2026-12-06T12:50:00.000Z",
  exchangeTimestamp: null,
  ingestionRunId: null,
};
const byLabel = (s: CompanyStatements, label: string) => {
  const p = s.periods.find((x) => x.label === label);
  if (!p) throw new Error(`no period ${label}`);
  return p;
};

describe("parsePeriodLabel", () => {
  it.each([
    ["FY26", "ANNUAL", "FY", "2026-03-31"],
    ["FY18", "ANNUAL", "FY", "2018-03-31"],
    ["Dec'25", "ANNUAL", "FY", "2025-12-31"],
    ["Sep'25", "QUARTERLY", "Q", "2025-09-30"],
    ["Q1 FY27", "QUARTERLY", "Q", "2026-06-30"],
    ["Q2 FY27", "QUARTERLY", "Q", "2026-09-30"],
    ["Q3 FY24", "QUARTERLY", "Q", "2023-12-31"],
    ["Q4 FY26", "QUARTERLY", "Q", "2026-03-31"],
    ["Q3 FY25 (Dec 2024)", "QUARTERLY", "Q", "2024-12-31"],
    ["Q4 FY24 (Mar 2024)", "QUARTERLY", "Q", "2024-03-31"],
  ] as const)("%s → %s ending %s", (label, freq, kind, end) => {
    expect(parsePeriodLabel(label, freq)).toEqual({ kind, periodEnd: end });
  });
  it("reads TTM and rejects what it does not know", () => {
    expect(parsePeriodLabel("TTM", "ANNUAL")).toEqual({ kind: "TTM", periodEnd: null });
    expect(parsePeriodLabel("H1 2026", "ANNUAL")).toBeNull();
  });
});

describe("resolveCompanies", () => {
  it("reads every company of a multi-company answer", () => {
    const c = resolveCompanies(F.ratiosFiveCompanies);
    expect(c.map((x) => x.ticker)).toEqual(["POLYCAB", "HDFCBANK", "BAJFINANCE", "IDEA", "CASTROLIND"]);
    expect(c[0]).toEqual({ requested: "POLYCAB", name: "Polycab India Ltd", sourceKey: "26603", ticker: "POLYCAB" });
  });
});

describe("getFinancialStatements parser: Polycab annual (consolidated, 9 years + TTM)", () => {
  const { statements: s, issues } = parseStatementsMarkdown(F.polycabAnnual, prov);

  it("identifies the company, basis, layout and periods, oldest first with TTM last", () => {
    expect(CompanyStatements.parse(s)).toBeTruthy();
    expect(s).toMatchObject({ symbol: "POLYCAB", companyName: "Polycab India Ltd", sourceKey: "26603", layout: "INDUSTRIAL", basis: "CONSOLIDATED", frequency: "ANNUAL" });
    expect(s.periods.map((p) => p.label)).toEqual(["FY18", "FY19", "FY20", "FY21", "FY22", "FY23", "FY24", "FY25", "FY26", "TTM"]);
    expect(byLabel(s, "FY26")).toMatchObject({ kind: "FY", periodEnd: "2026-03-31" });
    expect(byLabel(s, "TTM")).toMatchObject({ kind: "TTM", periodEnd: null });
  });

  it("reads P&L, balance-sheet and cash-flow lines into one period", () => {
    expect(byLabel(s, "FY26").values).toMatchObject({
      revenue: 28884, materialCost: 20587, manufacturingCost: 1920, operatingProfit: 4006, otherIncome: 236,
      interest: 243, depreciation: 386, pbt: 3613, tax: 905, pat: 2708, eps: 177.53,
      equityCapital: 151, reserves: 11856, totalBorrowings: 236, leaseLiabilities: 103, cash: 882,
      receivables: 3758, inventories: 5560, tradePayables: 6064, currentAssets: 14658, currentLiabilities: 7965,
      totalAssets: 20476, cfo: 3811, fixedAssetsPurchased: -1480, fixedAssetsSold: 9.87, dividendsPaid: -547,
    });
  });

  it("keeps printed ratios apart from inputs, and lines the source did not publish as null", () => {
    expect(byLabel(s, "FY26").reported).toMatchObject({ "OPM %": 13.9, "GPM %": 22.1, "Free Cash Flow": 2340, "CFO To PAT %": 140.7 });
    const ttm = byLabel(s, "TTM").values;
    expect(ttm).toMatchObject({ revenue: 34609, pat: 3202, eps: 210.44, manufacturingCost: null });
    expect(ttm.cash).toBeNull(); // balance sheets have no TTM column
    expect(ttm.cfo).toBeNull();
  });

  it("keeps a genuine zero (no lease liabilities before Ind AS 116)", () => {
    expect(byLabel(s, "FY18").values.leaseLiabilities).toBe(0);
  });

  it("raises no warnings on a statement whose arithmetic holds", () => {
    expect(issues.filter((i) => i.severity !== "INFO")).toEqual([]);
  });
});

describe("getFinancialStatements parser: quarterly", () => {
  const { statements: q } = parseStatementsMarkdown(F.polycabQuarterly, prov);
  it("reads 12 quarters with their quarter-end dates", () => {
    expect(q.frequency).toBe("QUARTERLY");
    expect(q.periods).toHaveLength(12);
    expect(q.periods[0]).toMatchObject({ label: "Q3 FY24", kind: "Q", periodEnd: "2023-12-31" });
    expect(q.periods.at(-1)).toMatchObject({ label: "Q2 FY27", periodEnd: "2026-09-30" });
    expect(q.periods.at(-1)!.values).toMatchObject({ revenue: 9899, operatingProfit: 1422, pat: 990, eps: 64.87 });
  });
  it("agrees with the annual TTM column: the last four quarters' EPS add up to TTM EPS", () => {
    const { statements: a } = parseStatementsMarkdown(F.polycabAnnual, prov);
    const sum = q.periods.slice(-4).reduce((acc, p) => acc + p.values.eps!, 0);
    expect(sum).toBeCloseTo(byLabel(a, "TTM").values.eps!, 2);
    const revenue = q.periods.slice(-4).reduce((acc, p) => acc + p.values.revenue!, 0);
    expect(revenue).toBe(byLabel(a, "TTM").values.revenue);
  });
});

describe("getFinancialStatements parser: lenders, calendar-year and loss-making companies", () => {
  it("reads the bank format and turns a printed 0 that is really missing into null", () => {
    const { statements: s, issues } = parseStatementsMarkdown(F.hdfcbankAnnual, prov);
    expect(s.layout).toBe("BANK");
    expect(byLabel(s, "FY26").values).toMatchObject({
      revenue: 348615, interestExpended: 185491, financingProfit: -40511, deposits: 3099638, advances: 3289536,
      totalBorrowings: 588485, investments: 1280216, pat: 79219,
    });
    expect(byLabel(s, "FY26").values.depreciation).toBe(4195);
    expect(byLabel(s, "TTM").values.depreciation).toBeNull();
    expect(issues).toContainEqual(expect.objectContaining({ code: "ZERO_AS_MISSING", key: "HDFCBANK:depreciation" }));
    expect(issues.filter((i) => i.severity === "WARNING")).toEqual([]);
  });

  it("reads the NBFC format", () => {
    const { statements: s, issues } = parseStatementsMarkdown(F.bajfinanceAnnual, prov);
    expect(s.layout).toBe("NBFC");
    expect(byLabel(s, "FY26").values).toMatchObject({ financingProfit: 27067, totalBorrowings: 435112, otherAssets: 540196, equityCapital: 622 });
    expect(issues.filter((i) => i.severity === "WARNING")).toEqual([]);
  });

  it("reads month-labelled fiscal years and standalone figures", () => {
    const { statements: s, issues } = parseStatementsMarkdown(F.castrolStandaloneAnnual, prov);
    expect(s.basis).toBe("STANDALONE");
    expect(s.periods.map((p) => [p.label, p.kind, p.periodEnd])).toEqual([
      ["Dec'23", "FY", "2023-12-31"],
      ["Dec'24", "FY", "2024-12-31"],
      ["Dec'25", "FY", "2025-12-31"],
      ["TTM", "TTM", null],
    ]);
    expect(byLabel(s, "Dec'25").values).toMatchObject({ exceptionalItems: -22.5, totalBorrowings: 62.8, leaseLiabilities: 62.8 });
    expect(byLabel(s, "Dec'23").values.exceptionalItems).toBe(0);
    expect(issues.filter((i) => i.severity === "WARNING")).toEqual([]);
  });

  it("keeps negative reserves and the exceptional gain inside other income", () => {
    const { statements: s } = parseStatementsMarkdown(F.ideaAnnual, prov);
    expect(byLabel(s, "FY26").values).toMatchObject({ reserves: -144101, equityCapital: 108343, exceptionalItems: 58607, otherIncome: 59148, pat: 34552 });
    expect(byLabel(s, "TTM").values.exceptionalItems).toBeNull();
  });
});

describe("getFinancialStatements parser: defects", () => {
  const head = `Companies: "ABC" → Abc Ltd (companyKey 1, ABC).\n\n## Abc Ltd — Consolidated annual financials (₹ Cr)\n\n### Profit & Loss\n\n`;
  it("rejects an answer without statements", () => {
    expect(() => parseStatementsMarkdown("No data for this company.", prov)).toThrow(ProviderResponseError);
  });
  it("reports lines it does not model and arithmetic that does not hold", () => {
    const text =
      head +
      "| ₹ Cr | FY25 | FY26 |\n|---|---|---|\n" +
      "| Revenue | 100 | 120 |\n| Operating Profit | 20 | 24 |\n| Other Income | 1 | 1 |\n| Interest Expense | 2 | 2 |\n" +
      "| Depreciation | 3 | 3 |\n| PBT | 16 | 90 |\n| Mystery Line | 5 | 6 |\n";
    const { issues } = parseStatementsMarkdown(text, prov);
    expect(issues).toContainEqual(expect.objectContaining({ code: "UNMAPPED_LINE_ITEM", severity: "INFO" }));
    expect(issues).toContainEqual(expect.objectContaining({ code: "PNL_IDENTITY_MISMATCH", severity: "WARNING", date: "2026-03-31" }));
    expect(issues.filter((i) => i.code === "PNL_IDENTITY_MISMATCH")).toHaveLength(1);
  });
});
