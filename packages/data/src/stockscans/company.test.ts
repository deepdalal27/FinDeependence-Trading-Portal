import { CompanySnapshot, FundamentalsBundle, type Provenance } from "@fd/core";
import { describe, expect, it } from "vitest";
import { FakeToolCaller } from "../__fixtures__/fake-caller.js";
import { POLYCAB_FINANCIALS } from "../__fixtures__/stockscans.js";
import { STOCKSCANS_FIXTURES as F } from "../__fixtures__/stockscans/index.js";
import {
  parseLenderAssetQuality,
  parsePeersMarkdown,
  parseRatiosMarkdown,
  parseShareholdingMarkdown,
  snapshotFromRatios,
} from "./company.js";
import { StockScansProvider } from "./provider.js";

const prov: Provenance = { source: "STOCKSCANS_MCP", tool: "t", retrievedAt: "2026-12-06T12:50:00.000Z", exchangeTimestamp: null, ingestionRunId: null };

describe("getRatios parser", () => {
  const m = parseRatiosMarkdown(F.ratiosFiveCompanies);
  it("keys values by ticker and drops units from metric names", () => {
    expect([...m.keys()]).toEqual(["POLYCAB", "HDFCBANK", "BAJFINANCE", "IDEA", "CASTROLIND"]);
    expect(m.get("POLYCAB")).toMatchObject({ Sector: "Cables", Industry: "Cables Power", "Equity Shares": 150710026, "Market Capitalization": 110757, "Last Result Date": "2026-10-15", "Next Result Date": null });
    expect(m.get("HDFCBANK")!["Pledged Percentage"]).toBeNull();
    expect(m.get("IDEA")!["Book Value"]).toBe(-4.09);
  });
  it("builds a validated snapshot", () => {
    const s = snapshotFromRatios("POLYCAB", "Polycab India Ltd", m.get("POLYCAB")!, prov);
    expect(CompanySnapshot.parse(s)).toBeTruthy();
    expect(s).toMatchObject({
      sector: "Cables", industry: "Cables Power", sharesOutstanding: 150710026, sharesOneYearBack: 150425898,
      marketCapCr: 110757, closePrice: 7349, dividendCr: 708, pledgedPct: 0, lastResultDate: "2026-10-15",
      nextResultDate: null, peMedian3y: null,
    });
  });
});

describe("getShareholding parser", () => {
  const s = parseShareholdingMarkdown(F.polycabShareholding, prov);
  it("reads the quarters oldest first with their quarter ends", () => {
    expect(s.quarters).toHaveLength(8);
    expect(s.quarters[0]).toMatchObject({ label: "Q3 FY25 (Dec 2024)", periodEnd: "2024-12-31", promoterPct: 63.05, fiiPct: 12.76 });
    expect(s.quarters.at(-1)).toMatchObject({ periodEnd: "2026-09-30", promoterPct: 61.44, fiiPct: 18.06, diiPct: 7.73, publicPct: 12.77, shareholders: 385413, governmentPct: null });
  });
  it("reads the pledge line, and leaves it null when absent", () => {
    expect(s.pledge).toEqual({ nowPct: 0, quarterAgoPct: 0, yearAgoPct: 0 });
    const without = parseShareholdingMarkdown(F.polycabShareholding.replace(/Promoter pledge.*\n/, ""), prov);
    expect(without.pledge).toEqual({ nowPct: null, quarterAgoPct: null, yearAgoPct: null });
  });
});

describe("getPeers parser", () => {
  const p = parsePeersMarkdown(F.polycabPeers, prov);
  it("marks the subject, keeps the source's median apart and keeps blanks null", () => {
    expect(p.industry).toBe("Cables Power");
    expect(p.rows).toHaveLength(7);
    expect(p.rows[0]).toMatchObject({ name: "Polycab India Ltd", isSubject: true, sourceKey: "26603", pe: 34.92, rocePct: 34.6 });
    expect(p.rows.filter((r) => r.isSubject)).toHaveLength(1);
    expect(p.rows.find((r) => r.name.startsWith("Diamond"))!.revenueCagr3yPct).toBeNull();
    expect(p.median).toMatchObject({ name: "Peer median", isSubject: false, pe: 31.21, rocePct: 22.4, debtToEquity: 0.42 });
  });
});

describe("lender asset-quality parser", () => {
  it("reads the quarterly NIM / NPA / CASA / CAR table and its standalone basis", () => {
    const aq = parseLenderAssetQuality(F.hdfcbankFinancials, prov)!;
    expect(aq.basis).toBe("STANDALONE");
    expect(aq.quarters).toHaveLength(10);
    expect(aq.quarters.at(-1)).toEqual({ label: "Q2 FY27", periodEnd: "2026-09-30", nimPct: 3.16, gnpaPct: 1.11, nnpaPct: 0.37, casaPct: 32, carPct: 18.87 });
  });
  it("returns null for a non-lender", () => {
    expect(parseLenderAssetQuality(POLYCAB_FINANCIALS, prov)).toBeNull();
  });
});

describe("StockScansProvider.getFundamentalsBundle", () => {
  it("assembles a validated bundle and degrades optional parts to null with a warning", async () => {
    const caller = new FakeToolCaller("stockscans", {
      getFinancialStatements: (a) => (a.period === "quarterly" ? F.polycabQuarterly : F.polycabAnnual),
      getRatios: () => F.ratiosFiveCompanies,
      getShareholding: () => F.polycabShareholding,
    });
    const provider = new StockScansProvider(caller, { now: () => new Date("2026-12-06T12:50:00Z") });
    const { bundle, issues } = await provider.getFundamentalsBundle("POLYCAB");
    expect(FundamentalsBundle.parse(bundle)).toBeTruthy();
    expect(bundle.annual!.periods).toHaveLength(10);
    expect(bundle.quarterly!.periods).toHaveLength(12);
    expect(bundle.snapshot!.sharesOutstanding).toBe(150710026);
    expect(bundle.shareholding!.quarters).toHaveLength(8);
    expect(bundle.peers).toBeNull();
    expect(bundle.assetQuality).toBeNull(); // not asked for a non-lender
    expect(issues).toContainEqual(expect.objectContaining({ code: "FETCH_FAILED", severity: "WARNING" }));
    expect(caller.calls.map((c) => c.name)).toEqual(["getFinancialStatements", "getFinancialStatements", "getRatios", "getShareholding", "getPeers"]);
    expect(caller.calls[0]!.args).toEqual({ companyKey: "POLYCAB", period: "annual", source: "consolidated", years: 12 });
  });
});
