import { describe, expect, it } from "vitest";
import { industrialBalanceSheet, industrialCashFlow, industrialPnl, resultsFiling, scaled } from "./__fixtures__.js";
import {
  assembleBundle, chooseBasis, decodeBundlePayload, encodeBundlePayload, fiscalYearLabel, periodsFromFiling, quarterLabel,
  type AssembleInput, type PeriodRecord,
} from "./assemble.js";
import type { FilingListing } from "./client.js";
import { readResultsFiling } from "./results.js";

const URL = "https://nsearchives.nseindia.in/corporate/xbrl/INDAS_TEST.xml";
const listing = (over: Partial<FilingListing> = {}): FilingListing => ({
  symbol: "TESTCO", format: "RESULTS", basis: "CONSOLIDATED", periodStart: null, periodEnd: "2026-03-31", audited: true, filedAt: "2026-05-10T09:00:00.000Z",
  revision: false, xbrl: URL, ...over,
});

describe("periods from one filing", () => {
  it("a fourth-quarter filing gives the quarter and the fiscal year, with the balance sheet and cash flow on the year", () => {
    const parsed = readResultsFiling(resultsFiling({
      symbol: "TESTCO", fyStart: "2025-04-01", fyEnd: "2026-03-31", quarter: ["2026-01-01", "2026-03-31"], ytd: ["2025-04-01", "2026-03-31"],
      pnl: industrialPnl(1), ytdPnl: { ...scaled(industrialPnl(1), 4), ...industrialCashFlow(1) }, bs: industrialBalanceSheet(1), eps: 14, ytdEps: 56, faceValue: 10, shares: 50_000_000, audited: true,
    }), URL);
    const rows = periodsFromFiling(listing(), parsed);
    expect(rows.map((r) => [r.kind, r.periodStart, r.periodEnd])).toEqual([["Q", "2026-01-01", "2026-03-31"], ["FY", "2025-04-01", "2026-03-31"]]);
    const [q, fy] = rows;
    expect(q!.values.totalAssets).toBeUndefined();
    expect(q!.values.cfo).toBeUndefined();
    expect(fy!.values).toMatchObject({ revenue: 4000, totalAssets: 2400, cfo: 420, eps: 56 });
    expect(fy!.extra).toMatchObject({ format: "RESULTS", audited: true, shares: 50_000_000, faceValue: 10, issues: [] });
    expect(fy!.extra.patTotal).toBeCloseTo(525, 4);
    expect([fy!.symbol, fy!.basis, fy!.layout, fy!.filedAt, fy!.xbrlUrl, fy!.fiscalYearEnd]).toEqual(["TESTCO", "CONSOLIDATED", "INDUSTRIAL", "2026-05-10T09:00:00.000Z", URL, "2026-03-31"]);
  });

  it("a half-year filing gives the quarter and the half year; a first quarter only the quarter", () => {
    const h1 = readResultsFiling(resultsFiling({
      symbol: "TESTCO", fyStart: "2026-04-01", fyEnd: "2027-03-31", quarter: ["2026-07-01", "2026-09-30"], ytd: ["2026-04-01", "2026-09-30"],
      pnl: industrialPnl(1.1), ytdPnl: { ...scaled(industrialPnl(1.1), 2), ...scaled(industrialCashFlow(1), 0.5) }, bs: industrialBalanceSheet(1.05), eps: 15, ytdEps: 30, faceValue: 10, shares: 50_000_000,
    }), URL);
    expect(periodsFromFiling(listing({ periodEnd: "2026-09-30" }), h1).map((r) => [r.kind, Object.keys(r.values).includes("totalAssets")])).toEqual([["Q", false], ["H1", true]]);
    const q1 = readResultsFiling(resultsFiling({
      symbol: "TESTCO", fyStart: "2026-04-01", fyEnd: "2027-03-31", quarter: ["2026-04-01", "2026-06-30"], pnl: industrialPnl(1), eps: 14, faceValue: 10, shares: 50_000_000,
    }), URL);
    expect(periodsFromFiling(listing({ periodEnd: "2026-06-30" }), q1).map((r) => r.kind)).toEqual(["Q"]);
  });
});

describe("basis", () => {
  const p = (basis: "CONSOLIDATED" | "STANDALONE", periodEnd: string) => ({ basis, kind: "Q" as const, periodEnd });
  it("is consolidated unless consolidated results stopped a year or more before standalone ones", () => {
    expect(chooseBasis([p("CONSOLIDATED", "2026-09-30"), p("STANDALONE", "2026-09-30")])).toBe("CONSOLIDATED");
    expect(chooseBasis([p("CONSOLIDATED", "2025-12-31"), p("STANDALONE", "2026-09-30")])).toBe("CONSOLIDATED");
    expect(chooseBasis([p("CONSOLIDATED", "2024-09-30"), p("STANDALONE", "2026-09-30")])).toBe("STANDALONE");
    expect(chooseBasis([p("STANDALONE", "2026-09-30")])).toBe("STANDALONE");
    expect(chooseBasis([])).toBeNull();
  });
});

// ---------------------------------------------------------------- assembly

const NOW = new Date("2026-12-09T03:00:00Z");

/** A fiscal year ending 31 March of `year`: growing 10% a year, EPS on the share basis of its filing date. */
function year(y: number, opts: { eps?: number; shares?: number; basis?: "CONSOLIDATED" | "STANDALONE" } = {}): PeriodRecord {
  const size = 1.1 ** (y - 2020);
  const pnl = scaled(industrialPnl(1), 4 * size);
  return {
    basis: opts.basis ?? "CONSOLIDATED", kind: "FY", periodStart: `${y - 1}-04-01`, periodEnd: `${y}-03-31`, layout: "INDUSTRIAL", fiscalYearEnd: `${y}-03-31`,
    filedAt: `${y}-05-15T10:00:00.000Z`, xbrlUrl: `${URL}?fy=${y}`,
    values: {
      revenue: pnl.RevenueFromOperations!, expenses: 800 * 4 * size, operatingProfit: 200 * 4 * size, otherIncome: 15 * 4 * size, depreciation: 30 * 4 * size,
      interest: 10 * 4 * size, pbt: pnl.ProfitBeforeTax!, tax: pnl.TaxExpense!, pat: pnl.ProfitLossForPeriod!, eps: opts.eps ?? Math.round((pnl.ProfitLossForPeriod! * 1e7) / 50_000_000 * 100) / 100,
      equityCapital: 50, reserves: 1500 * size, totalBorrowings: 270, cash: 200 * size, fixedAssets: 1000 * size, totalAssets: 2400 * size,
      totalLiabilities: 2400 * size, receivables: 400 * size, inventories: 500 * size, cfo: 420 * size, fixedAssetsPurchased: -180 * size, dividendsPaid: -60 * size,
    },
    extra: { format: "RESULTS", audited: true, shares: opts.shares ?? 50_000_000, faceValue: 10, patTotal: null, lender: null, issues: [] },
  };
}

/** A quarter ending on `end` (a month end), with a quarter of the year's flows. */
function quarter(end: string, opts: { eps?: number; shares?: number; kind?: PeriodRecord["kind"]; start?: string; filedAt?: string } = {}): PeriodRecord {
  const y = Number(end.slice(0, 4));
  const size = 1.1 ** (y - 2020);
  return {
    basis: "CONSOLIDATED", kind: opts.kind ?? "Q", periodStart: opts.start ?? end.slice(0, 8) + "01", periodEnd: end, layout: "INDUSTRIAL", fiscalYearEnd: null,
    filedAt: opts.filedAt ?? null, xbrlUrl: `${URL}?q=${end}`,
    values: { revenue: 1000 * size, pat: 131.25 * size, pbt: 175 * size, tax: 43.75 * size, eps: opts.eps ?? Math.round(((131.25 * size * 1e7) / 50_000_000) * 100) / 100 },
    extra: { format: "INTEGRATED", audited: false, shares: opts.shares ?? 50_000_000, faceValue: 10, patTotal: null, lender: null, issues: [] },
  };
}

const QUARTER_ENDS = ["2024-06-30", "2024-09-30", "2024-12-31", "2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"];

const input = (over: Partial<AssembleInput> = {}): AssembleInput => ({
  symbol: "TESTCO", companyName: "Testco Limited", sector: "Capital Goods", industry: null,
  periods: [...[2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map((y) => year(y)), ...QUARTER_ENDS.map((e) => quarter(e))],
  shareholding: [], pledges: [], actions: [], now: NOW, ...over,
});

describe("assembling a company's bundle", () => {
  it("keeps the last eight fiscal years and twelve quarters, labelled, with provenance", () => {
    const a = assembleBundle(input());
    expect([a.basis, a.layout, a.latestPeriod]).toEqual(["CONSOLIDATED", "INDUSTRIAL", "2026-09-30"]);
    const fy = a.bundle.annual!;
    expect(fy.periods.map((p) => p.label)).toEqual(["FY19", "FY20", "FY21", "FY22", "FY23", "FY24", "FY25", "FY26"]);
    expect(fy.periods.every((p) => p.kind === "FY")).toBe(true);
    expect(fy.provenance).toMatchObject({ source: "NSE_FILINGS", retrievedAt: NOW.toISOString() });
    expect([fy.frequency, fy.basis, fy.layout, fy.companyName]).toEqual(["ANNUAL", "CONSOLIDATED", "INDUSTRIAL", "Testco Limited"]);
    // every statement field present, missing ones null (never 0)
    expect(fy.periods[0]!.values.employeeCost).toBeNull();
    expect(a.bundle.quarterly!.periods.map((p) => p.label)).toEqual(QUARTER_ENDS.map(quarterLabel));
    expect(a.bundle.snapshot).toMatchObject({ symbol: "TESTCO", sharesOutstanding: 50_000_000, lastResultDate: "2026-05-15", sector: "Capital Goods" });
    expect([fiscalYearLabel("2024-03-31"), fiscalYearLabel("2024-12-31"), quarterLabel("2026-09-30")]).toEqual(["FY24", "Dec'24", "Sep'26"]);
  });

  it("restates EPS and share counts for a bonus issue after the filings", () => {
    // 1:1 bonus with ex-date 27 Aug 2025: filings before it are on half today's share count
    const actions = [{ exDate: "2025-08-27", adjustmentFactor: 0.5, actionType: "BONUS" }];
    const periods = [
      ...[2024, 2025, 2026].map((y) => year(y, y === 2026 ? { shares: 100_000_000 } : {})),
      quarter("2025-06-30", { filedAt: "2025-08-01T10:00:00.000Z", eps: 30 }),
      quarter("2025-09-30", { filedAt: "2025-10-30T10:00:00.000Z", eps: 15, shares: 100_000_000 }),
    ];
    periods[2] = { ...periods[2]!, filedAt: "2026-05-15T10:00:00.000Z" };
    const a = assembleBundle(input({ periods, actions }));
    const fy = new Map(a.bundle.annual!.periods.map((p) => [p.label, p]));
    expect(fy.get("FY25")!.values.eps).toBeCloseTo(year(2025).values.eps! / 2, 4);
    expect(fy.get("FY25")!.reported["EPS as filed"]).toBe(year(2025).values.eps);
    expect(fy.get("FY26")!.values.eps).toBe(year(2026).values.eps); // filed after the bonus: already on the new basis
    expect(fy.get("FY26")!.reported["EPS as filed"]).toBeUndefined();
    const q = new Map(a.bundle.quarterly!.periods.map((p) => [p.label, p.values.eps]));
    expect([q.get("Jun'25"), q.get("Sep'25")]).toEqual([15, 15]);
    // shares today; two years back on that date's basis (before the bonus), as the engine reads it
    expect(a.bundle.snapshot).toMatchObject({ sharesOutstanding: 100_000_000, sharesTwoYearsBack: 50_000_000 });
  });

  it("leaves out earlier share counts when the count doubled with no bonus or split on record", () => {
    const periods = [2024, 2025, 2026].map((y) => year(y, y === 2026 ? { shares: 100_000_000 } : {}));
    const a = assembleBundle(input({ periods }));
    expect(a.bundle.snapshot).toMatchObject({ sharesOutstanding: 100_000_000, sharesOneYearBack: null, sharesTwoYearsBack: null });
    expect(a.notes.join(" ")).toMatch(/no bonus or split on record/);
  });

  it("derives a missing fourth quarter as the year less nine months", () => {
    const nine = { ...quarter("2025-12-31", { kind: "9M", start: "2025-04-01" }), values: { revenue: 3000, pat: 400, eps: 8 } };
    const fy26 = { ...year(2026), values: { ...year(2026).values, revenue: 4100, pat: 540, eps: 10.8 } };
    const a = assembleBundle(input({ periods: [year(2025), fy26, nine, quarter("2025-09-30"), quarter("2025-12-31")] }));
    const q4 = a.bundle.quarterly!.periods.find((p) => p.periodEnd === "2026-03-31")!;
    expect([q4.label, q4.values.revenue, q4.values.pat, q4.values.eps]).toEqual(["Mar'26", 1100, 140, 2.8]);
    expect(q4.reported["Derived: fiscal year less nine months"]).toBe(1);
    expect(q4.values.totalAssets).toBeNull(); // flow lines only
  });

  it("uses one basis, and banks' NPA ratios from their standalone results", () => {
    const lender = { gnpaPct: 1.85, nnpaPct: 0.42, cet1Pct: 16.1, tier1Pct: 17.2, carPct: null };
    const bankQ = (basis: "CONSOLIDATED" | "STANDALONE", end: string): PeriodRecord => ({
      ...quarter(end), basis, layout: "BANK", extra: { ...quarter(end).extra, lender: basis === "STANDALONE" ? lender : null },
    });
    const periods = [
      { ...year(2025), layout: "BANK" as const }, { ...year(2026), layout: "BANK" as const },
      bankQ("CONSOLIDATED", "2026-06-30"), bankQ("STANDALONE", "2026-06-30"), bankQ("CONSOLIDATED", "2026-09-30"), bankQ("STANDALONE", "2026-09-30"),
    ];
    const a = assembleBundle(input({ periods }));
    expect([a.basis, a.layout]).toEqual(["CONSOLIDATED", "BANK"]);
    expect(a.bundle.quarterly!.periods).toHaveLength(2); // the consolidated quarters only
    expect(a.bundle.assetQuality).toMatchObject({ basis: "STANDALONE", quarters: [{ label: "Jun'26", gnpaPct: 1.85, nnpaPct: 0.42, nimPct: null, casaPct: null, carPct: null }, { label: "Sep'26" }] });
  });

  it("adds shareholding quarters and the promoter pledge now, a quarter and a year ago", () => {
    const sh = (periodEnd: string, promoterPct: number) => ({ periodEnd, filedAt: null, promoterPct, publicPct: 100 - promoterPct, fiiPct: null, diiPct: null, governmentPct: null, shareholders: null, totalShares: null });
    const pl = (asOf: string, pct: number) => ({ asOf, promoterPledgedPct: pct, promoterPct: 55, allPledgedPct: pct * 0.55, totalShares: 50_000_000, retrievedAt: NOW.toISOString() });
    const a = assembleBundle(input({
      shareholding: [sh("2025-09-30", 56), sh("2025-12-31", 55.5), sh("2026-03-31", 55), sh("2026-06-30", 55), sh("2026-09-30", 54)],
      pledges: [pl("2025-09-30", 4), pl("2026-06-30", 6), pl("2026-09-30", 8)],
    }));
    expect(a.bundle.shareholding!.quarters.map((q) => [q.label, q.promoterPct, q.publicPct])).toEqual([
      ["Sep'25", 56, 44], ["Dec'25", 55.5, 44.5], ["Mar'26", 55, 45], ["Jun'26", 55, 45], ["Sep'26", 54, 46],
    ]);
    expect(a.bundle.shareholding!.pledge).toEqual({ nowPct: 8, quarterAgoPct: 6, yearAgoPct: 4 });
    expect(a.bundle.snapshot!.pledgedPct).toBe(8);
  });

  it("returns no statements for a company without filings", () => {
    const a = assembleBundle(input({ periods: [] }));
    expect([a.bundle.annual, a.bundle.quarterly, a.bundle.snapshot, a.basis]).toEqual([null, null, null, null]);
  });
});

describe("bundle payload", () => {
  it("round-trips through compressed text", () => {
    const { bundle } = assembleBundle(input());
    const monthEnds = [{ date: "2026-10-30", close: 512.5 }, { date: "2026-11-27", close: 530 }];
    const text = encodeBundlePayload(bundle, monthEnds);
    expect(text).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(text.length).toBeLessThan(JSON.stringify(bundle).length / 2);
    expect(decodeBundlePayload(text)).toEqual({ v: 1, bundle, monthEnds });
    expect(() => decodeBundlePayload("bm90IGd6aXA=")).toThrow();
  });
});
