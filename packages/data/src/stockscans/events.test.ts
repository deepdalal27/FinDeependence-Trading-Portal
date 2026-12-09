import { describe, expect, it } from "vitest";
import { DEMO_EVENTS, DEMO_RESULT } from "../__fixtures__/stockscans-demo.js";
import { ProviderResponseError } from "../mcp/types.js";
import { isStockScansUrl, parseCorporateEvents, parseDayMonthYear, parseLatestResult } from "./events.js";

const prov = { source: "STOCKSCANS_MCP" as const, tool: "t", retrievedAt: "2026-12-09T12:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };

const RESULT = DEMO_RESULT;
const EVENTS = DEMO_EVENTS;

describe("parseDayMonthYear", () => {
  it("reads the source's day-month-year dates and nothing else", () => {
    expect(parseDayMonthYear("30 Oct 2026")).toBe("2026-10-30");
    expect(parseDayMonthYear("5 Jun 2026")).toBe("2026-06-05");
    expect(parseDayMonthYear("05 June 2026")).toBe("2026-06-05");
    expect(parseDayMonthYear("—")).toBeNull();
    expect(parseDayMonthYear("2026-10-30")).toBeNull();
    expect(parseDayMonthYear("40 Oct 2026")).toBeNull();
    expect(parseDayMonthYear(undefined)).toBeNull();
  });
});

describe("parseLatestResult", () => {
  const r = parseLatestResult(RESULT, prov);

  it("reads the heading, the declaration date and the periods", () => {
    expect(r).toMatchObject({ companyName: "Demo Cables Ltd", ticker: "DEMOCAB", quarter: "Q2 FY27", basis: "consolidated", declared: "2026-11-04" });
    expect(r.periods).toEqual(["Q2 FY27", "Q1 FY27", "Q2 FY26"]);
    expect(r.link).toBe("https://www.stockscans.in/company/NSE:DEMOCAB");
    expect(r.provenance).toBe(prov);
  });

  it("parses every line with its unit, keeping a missing value missing (never 0)", () => {
    expect(r.lines.map((l) => [l.label, l.unit])).toEqual([
      ["Revenue", "cr"],
      ["EBITDA (operating profit)", "cr"],
      ["PBT", "cr"],
      ["PAT", "cr"],
      ["EBITDA margin", "pct"],
      ["Net margin", "pct"],
      ["EPS ₹", "inr"],
    ]);
    expect(r.lines[0]).toEqual({ label: "Revenue", unit: "cr", values: [1250, 1100, 1000], qoq: "+13.6%", yoy: "+25.0%" });
    expect(r.lines[3]).toEqual({ label: "PAT", unit: "cr", values: [90, 71, null], qoq: "+26.8%", yoy: null });
    expect(r.lines[4]!.values).toEqual([12, 11, 11]);
    expect(r.lines[4]!.qoq).toBe("+100bps");
  });

  it("keeps only links to StockScans' own sites, and the footnotes", () => {
    expect(r.documents).toEqual([
      { label: "Results filing", url: "https://assets.stockscans.in/docs/demo-results.pdf" },
      { label: "Investor presentation", url: "https://assets.stockscans.in/docs/demo-deck.pdf" },
    ]);
    expect(r.notes).toEqual(["Margin changes in basis points. EBITDA = operating profit before other income, depreciation, interest and tax."]);
  });

  it("reads a result without a basis label", () => {
    const x = parseLatestResult(RESULT.replace(" (consolidated)", ""), prov);
    expect(x.basis).toBeNull();
    expect(x.quarter).toBe("Q2 FY27");
  });

  it("refuses an answer without a result", () => {
    expect(() => parseLatestResult(`Companies: "X" → X Ltd (companyKey 1, X).\n\nNo results declared yet.`, prov)).toThrow(ProviderResponseError);
  });
});

describe("parseCorporateEvents", () => {
  const e = parseCorporateEvents(EVENTS, prov);

  it("reads the heading and the source's own sentences", () => {
    expect(e).toMatchObject({ companyName: "Demo Cables Ltd", ticker: "DEMOCAB", since: "2025-11-09", link: "https://www.stockscans.in/company/NSE:DEMOCAB" });
    expect(e.facts).toEqual([
      "Past results board meetings (2): 04 Nov 2026, 05 Aug 2026.",
      "Dividends with record date in the last 12 months: ₹2/share across 1 payout.",
    ]);
    expect(e.notes).toEqual(["Record date decides who is entitled to a dividend, bonus, split or rights issue."]);
  });

  it("keeps each table as text, with the record date of each row", () => {
    expect(e.tables).toHaveLength(1);
    const t = e.tables[0]!;
    expect(t.title).toBe("Corporate actions");
    expect(t.columns).toEqual(["Record date", "Event", "Details", "Announced"]);
    expect(t.rows[0]).toEqual(["15 Jan 2027", "Bonus", "1:1 bonus issue", "04 Nov 2026"]);
    expect(t.dates).toEqual(["2027-01-15", "2026-06-12", null]);
  });

  it("refuses an answer that is not a list of events", () => {
    expect(() => parseCorporateEvents("Company not found.", prov)).toThrow(ProviderResponseError);
  });
});

describe("isStockScansUrl", () => {
  it("accepts https links on stockscans.in only", () => {
    expect(isStockScansUrl("https://assets.stockscans.in/docs/a.pdf")).toBe(true);
    expect(isStockScansUrl("https://stockscans.in/x")).toBe(true);
    expect(isStockScansUrl("http://assets.stockscans.in/docs/a.pdf")).toBe(false);
    expect(isStockScansUrl("https://stockscans.in.evil.example/x")).toBe(false);
    expect(isStockScansUrl("https://notstockscans.in/x")).toBe(false);
    expect(isStockScansUrl("javascript:alert(1)")).toBe(false);
  });
});
