import { describe, expect, it } from "vitest";
import { DEMO_ANNUAL } from "../__fixtures__/stockscans-demo.js";
import { parseStatementsMarkdown } from "./statements.js";

const prov = { source: "STOCKSCANS_MCP" as const, tool: "getFinancialStatements", retrievedAt: "2026-12-09T12:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };

describe("the made-up StockScans company", () => {
  it("parses as a consistent set of statements (the identities the parser checks all hold)", () => {
    const { statements: s, issues } = parseStatementsMarkdown(DEMO_ANNUAL, prov);
    expect(s).toMatchObject({ symbol: "DEMOCAB", companyName: "Demo Cables Ltd", basis: "CONSOLIDATED", frequency: "ANNUAL", layout: "INDUSTRIAL" });
    expect(s.periods.map((p) => p.label)).toEqual(["FY24", "FY25", "FY26", "TTM"]);
    expect(issues.filter((i) => i.severity !== "INFO")).toEqual([]);
    const fy26 = s.periods[2]!.values;
    expect([fy26.revenue, fy26.pat, fy26.totalAssets, fy26.cfo, fy26.totalBorrowings]).toEqual([4800, 430, 3680, 480, 90]);
  });
});
