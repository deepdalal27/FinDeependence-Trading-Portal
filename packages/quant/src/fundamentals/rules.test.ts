/**
 * Rules of the fundamental engine on small synthetic companies: red flags and their thresholds, the DCF maths,
 * point-in-time analysis (no look-ahead), the stock's own P/E band and per-share basis handling.
 * Expected numbers are hand calculations (see docs/FUNDAMENTALS.md).
 */
import {
  addMonths,
  resultsDeadline,
  shareholdingDeadline,
  type CompanySnapshot,
  type FundamentalsBundle,
  type IsoDate,
  type LenderAssetQuality,
  type ShareholdingPattern,
  type StatementPeriod,
  type StatementValues,
} from "@fd/core";
import { describe, expect, it } from "vitest";
import { fy, healthyYears, polycabBundle, prov, realBundle, syntheticBundle } from "./__fixtures__.js";
import { dcfEnterpriseValue, impliedInitialGrowth, runDcf, type DcfInputs } from "./dcf.js";
import { perShareBasisFactor } from "./ownership.js";
import { analyzeFundamentals, type FundamentalOptions, type FundamentalReport } from "./report.js";
import { coreEps, earningsTimeline, peBand, type ClosePoint } from "./valuation.js";
import { buildView } from "./view.js";

const report = (b: FundamentalsBundle, opts: FundamentalOptions = {}) => analyzeFundamentals(b, opts);
const flag = (r: FundamentalReport, code: string) => r.redFlags.find((f) => f.code === code) ?? null;
const severity = (r: FundamentalReport, code: string) => flag(r, code)?.severity ?? null;
/** The healthy five-year company with FY26 overridden. */
const withFy26 = (over: Partial<StatementValues>, extra: Partial<FundamentalsBundle> = {}) => syntheticBundle(healthyYears({ FY26: over }), extra);

function snapshot(over: Partial<CompanySnapshot> = {}): CompanySnapshot {
  return {
    symbol: "TEST", companyName: "Test Ltd", sector: null, industry: null,
    sharesOutstanding: 100_000_000, sharesOneYearBack: null, sharesTwoYearsBack: null,
    marketCapCr: null, closePrice: null, dividendCr: null, pledgedPct: null, lastResultDate: null, nextResultDate: null,
    peMedian3y: null, peMedian5y: null, peMedian10y: null, industryPeMedian: null, metrics: {},
    provenance: prov("getRatios"),
    ...over,
  };
}

function holdings(promoter: number[], pledge: Partial<ShareholdingPattern["pledge"]> = {}): ShareholdingPattern {
  const ends = ["2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30"];
  return {
    symbol: "TEST",
    quarters: promoter.map((p, i) => ({ label: ends[i]!.slice(0, 7), periodEnd: ends[i]!, promoterPct: p, fiiPct: null, diiPct: null, governmentPct: null, publicPct: null, shareholders: null })),
    pledge: { nowPct: 0, quarterAgoPct: 0, yearAgoPct: 0, ...pledge },
    provenance: prov("getShareholding"),
  };
}

function assetQuality(rows: Array<{ end: string; gnpa: number; nnpa: number; nim: number; car: number }>): LenderAssetQuality {
  return {
    symbol: "TEST", basis: "STANDALONE",
    quarters: rows.map((r) => ({ label: r.end.slice(0, 7), periodEnd: r.end, gnpaPct: r.gnpa, nnpaPct: r.nnpa, nimPct: r.nim, casaPct: null, carPct: r.car })),
    provenance: prov("getFinancials"),
  };
}

describe("red flags", () => {
  it("a healthy, cash-generative company raises none", () => {
    const r = report(syntheticBundle(healthyYears()));
    expect(r.status).toBe("OK");
    expect(r.redFlags).toEqual([]);
    expect(r.dcf).toMatchObject({ status: "INSUFFICIENT_DATA", reason: "no reference price supplied" });
  });

  it("receivables: flags a jump in days that outruns revenue, and only past the threshold", () => {
    const f = flag(report(withFy26({ receivables: 300 })), "RECEIVABLES_BUILDUP");
    expect(f?.severity).toBe("WARNING");
    expect(f!.facts.map((x) => x.value)).toEqual([
      expect.closeTo(74.79, 2), expect.closeTo(43.8, 6), expect.closeTo(87.8287, 3), expect.closeTo(10, 6),
    ]);
    // 62.3 days vs 43.8: an 18.5-day rise is below the 20-day threshold, though receivables grew 57%.
    expect(flag(report(withFy26({ receivables: 250 })), "RECEIVABLES_BUILDUP")).toBeNull();
  });

  it("inventory: days on cost of goods (material + manufacturing)", () => {
    const f = flag(report(withFy26({ inventories: 400 })), "INVENTORY_BUILDUP");
    expect(f?.severity).toBe("WARNING");
    expect(f!.facts[0]!.value).toBeCloseTo(166.1999, 3);
    expect(f!.facts[1]!.value).toBeCloseTo(91.25, 6);
  });

  it("debt surge needs both a sharp rise and a meaningful debt-to-equity", () => {
    const r = report(withFy26({ totalBorrowings: 700 }));
    expect(flag(r, "DEBT_SURGE")?.facts.map((x) => x.value)).toEqual([expect.closeTo(162.9602, 3), expect.closeTo(0.62229, 4)]);
    expect(flag(r, "HIGH_LEVERAGE")).toBeNull(); // D/E 0.62, net debt/EBITDA 2.38
    // Debt doubled, but D/E is 0.47: not flagged.
    expect(flag(report(withFy26({ totalBorrowings: 2 * 200 * 1.1 ** 3 })), "DEBT_SURGE")).toBeNull();
  });

  it("high leverage takes the worse of debt-to-equity and net debt to EBITDA", () => {
    expect(severity(report(withFy26({ totalBorrowings: 2000, cash: 1300 })), "HIGH_LEVERAGE")).toBe("WARNING"); // D/E 1.78, ND/EBITDA 2.66
    expect(severity(report(withFy26({ totalBorrowings: 2000 })), "HIGH_LEVERAGE")).toBe("CRITICAL"); // ND/EBITDA 7.31
  });

  it("interest cover is on core EBIT (PBT − exceptional items + interest)", () => {
    expect(flag(report(withFy26({ interest: 60, pbt: 90 })), "WEAK_INTEREST_COVER")).toMatchObject({ severity: "WARNING", facts: [{ value: 2.5 }] });
    const r = report(withFy26({ interest: 100, pbt: 40 }));
    expect(flag(r, "WEAK_INTEREST_COVER")).toMatchObject({ severity: "CRITICAL", facts: [{ value: 1.4 }] });
    expect(severity(r, "OTHER_INCOME_DEPENDENCE")).toBe("INFO"); // other income 14.6 of PBT 40
    // A one-off gain does not rescue the cover: 1.4 stays 1.4 whatever exceptional items are added to PBT.
    expect(flag(report(withFy26({ interest: 100, pbt: 240, exceptionalItems: 200 })), "WEAK_INTEREST_COVER")?.facts[0]!.value).toBeCloseTo(1.4, 9);
  });

  it("cash conversion over three years; negative cumulative cash flow is critical", () => {
    const weak = report(syntheticBundle(healthyYears({ FY24: { cfo: 20 }, FY25: { cfo: 20 }, FY26: { cfo: 20 } })));
    expect(flag(weak, "WEAK_CASH_CONVERSION")).toMatchObject({ severity: "WARNING" });
    expect(flag(weak, "WEAK_CASH_CONVERSION")!.facts[0]!.value).toBeCloseTo(13.3758, 3);
    expect(severity(weak, "NEGATIVE_FCF_STREAK")).toBe("INFO"); // capex exceeded cash flow in FY24–FY26
    const burning = report(syntheticBundle(healthyYears({ FY24: { cfo: -10 }, FY25: { cfo: -10 }, FY26: { cfo: -10 } })));
    expect(severity(burning, "WEAK_CASH_CONVERSION")).toBe("CRITICAL");
  });

  it("exceptional items: a warning when material, critical when they are the whole profit", () => {
    expect(severity(report(withFy26({ exceptionalItems: 30 })), "ONE_OFF_EARNINGS")).toBe("WARNING"); // 13.7% of PBT
    expect(severity(report(withFy26({ exceptionalItems: 20 })), "ONE_OFF_EARNINGS")).toBe(null); // 9.1% of PBT
    expect(severity(report(withFy26({ exceptionalItems: 250 })), "ONE_OFF_EARNINGS")).toBe("CRITICAL"); // PBT without it: −30.4
  });

  it("promoter pledge: level and a rise over the year", () => {
    const pledged = (nowPct: number, yearAgoPct: number) => severity(report(syntheticBundle(healthyYears(), { shareholding: holdings([60, 60, 60, 60, 60], { nowPct, yearAgoPct }) })), "PROMOTER_PLEDGE");
    expect(pledged(0, 0)).toBeNull();
    expect(pledged(2, 0)).toBe("INFO");
    expect(pledged(6, 0)).toBe("WARNING"); // rose 6 pp in a year
    expect(pledged(12, 11)).toBe("WARNING");
    expect(pledged(30, 30)).toBe("CRITICAL");
  });

  it("promoter selling: holding now vs the same quarter a year ago", () => {
    const selling = (latest: number) => report(syntheticBundle(healthyYears(), { shareholding: holdings([60, 59.8, 59.5, 59, latest]) }));
    expect(flag(selling(57.5), "PROMOTER_SELLING")).toMatchObject({ severity: "WARNING", facts: [{ value: -2.5 }, { value: 57.5 }] });
    expect(severity(selling(58.8), "PROMOTER_SELLING")).toBe("INFO");
    expect(severity(selling(59.5), "PROMOTER_SELLING")).toBeNull();
  });

  it("dilution is measured after undoing bonus issues and splits", () => {
    const shares = (now: number, twoYearsBack: number, corporateActions: FundamentalOptions["corporateActions"]) =>
      report(syntheticBundle(healthyYears(), { snapshot: snapshot({ sharesOutstanding: now, sharesTwoYearsBack: twoYearsBack }) }), { corporateActions });
    expect(severity(shares(110e6, 100e6, []), "DILUTION")).toBe("WARNING");
    expect(severity(shares(125e6, 100e6, []), "DILUTION")).toBe("CRITICAL");
    const bonus = [{ exDate: "2025-08-26", adjustmentFactor: 0.5, actionType: "BONUS" }];
    const r = shares(200e6, 100e6, bonus);
    expect(r.metrics.shareCountChange2yPct!.value).toBeCloseTo(0, 9);
    expect(flag(r, "DILUTION")).toBeNull();
    // Without corporate-action data a doubling cannot be told apart from issuance: no number, no flag.
    const blind = shares(200e6, 100e6, null);
    expect(blind.metrics.shareCountChange2yPct!.value).toBeNull();
    expect(flag(blind, "DILUTION")).toBeNull();
  });

  it("lenders: NPA level and trend, capital by lender type, margin squeeze; no industrial leverage flags", () => {
    const lender = (layout: "BANK" | "NBFC", latest: { gnpa: number; nnpa: number; nim: number; car: number }, over: Partial<StatementValues> = {}) =>
      report(syntheticBundle(healthyYears({ FY26: over }), { assetQuality: assetQuality([{ end: "2025-09-30", gnpa: 4.4, nnpa: 1, nim: 3.5, car: 14 }, { end: "2026-09-30", ...latest }]) }, layout));
    const r = lender("BANK", { gnpa: 5.2, nnpa: 2.1, nim: 3.1, car: 12.5 }, { totalBorrowings: 50_000 });
    expect(r.redFlags.map((f) => `${f.code}:${f.severity}`)).toEqual(["HIGH_NPA:WARNING", "RISING_NPA:WARNING", "LOW_CAPITAL:WARNING", "NIM_COMPRESSION:INFO"]);
    expect(severity(lender("BANK", { gnpa: 8.5, nnpa: 1, nim: 3.5, car: 11 }), "HIGH_NPA")).toBe("CRITICAL");
    expect(severity(lender("BANK", { gnpa: 4, nnpa: 1, nim: 3.5, car: 11 }), "LOW_CAPITAL")).toBe("CRITICAL");
    expect(severity(lender("BANK", { gnpa: 4, nnpa: 1, nim: 3.5, car: 17 }), "LOW_CAPITAL")).toBeNull();
    expect(severity(lender("NBFC", { gnpa: 4, nnpa: 1, nim: 3.5, car: 17 }), "LOW_CAPITAL")).toBe("WARNING"); // NBFC bar is 18%
    expect(r.dcf).toMatchObject({ status: "NOT_APPLICABLE", reason: "DCF is computed for non-financial companies only" });
    expect(r.notAssessed.map((n) => n.item)).toContain("Credit cost and provisioning coverage");
  });

  it("insurers get earnings, book value and ownership only, and say so", () => {
    const r = report(syntheticBundle(healthyYears(), {}, "INSURER"));
    expect(r.sections.health).toBeUndefined();
    expect(r.metrics.ebitdaCagr3y).toBeUndefined();
    expect(r.metrics.patCagr3y!.value).not.toBeNull();
    expect(r.metrics.roePct!.value).not.toBeNull();
    expect(r.notAssessed.at(-1)!.item).toMatch(/^Insurer metrics/);
  });

  it("stale statements make the report insufficient and raise a flag", () => {
    const r = report(syntheticBundle(healthyYears()), { asOf: "2027-11-01" });
    expect(r.status).toBe("INSUFFICIENT_DATA");
    expect(r.insufficient).toEqual(["latest annual statements (FY26) are more than 18 months old"]);
    expect(severity(r, "STALE_FINANCIALS")).toBe("WARNING");
    expect(report(syntheticBundle(healthyYears()), { asOf: "2027-09-01" }).status).toBe("OK");
  });

  it("thresholds are configurable", () => {
    expect(severity(report(syntheticBundle(healthyYears()), { thresholds: { debtToEquityWarn: 0.2 } }), "HIGH_LEVERAGE")).toBe("WARNING"); // D/E 0.26
  });

  it("are sorted most severe first, and every flag shows its facts apart from its interpretation", () => {
    const r = report(withFy26({ interest: 100, pbt: 40, totalBorrowings: 700 }));
    expect(r.redFlags.map((f) => `${f.code}:${f.severity}`)).toEqual(["WEAK_INTEREST_COVER:CRITICAL", "DEBT_SURGE:WARNING", "OTHER_INCOME_DEPENDENCE:INFO"]);
    for (const f of r.redFlags) {
      expect(f.facts.length).toBeGreaterThan(0);
      expect(f.interpretation.length).toBeGreaterThan(20);
    }
  });
});

describe("insufficient data", () => {
  it("refuses without annual statements, with one year, or without revenue and PAT", () => {
    expect(report(syntheticBundle([]), {}).insufficient).toEqual(["fewer than two fiscal years of statements"]);
    expect(report({ ...syntheticBundle([]), annual: null }).insufficient).toEqual(["no annual statements"]);
    const oneYear = report(syntheticBundle(healthyYears().slice(-1)));
    expect(oneYear).toMatchObject({ status: "INSUFFICIENT_DATA", insufficient: ["fewer than two fiscal years of statements"] });
    const noPat = report(withFy26({ pat: null }));
    expect(noPat.insufficient).toEqual(["FY26 lacks revenue or PAT"]);
    expect(noPat.metrics.patGrowthYoy!.value).toBeNull();
  });
});

describe("DCF maths", () => {
  it("with constant growth it equals the Gordon growth model", () => {
    const v = dcfEnterpriseValue({ discountRatePct: 10, terminalGrowthPct: 5, years: 10, initialGrowthPct: 5, baseFcfCr: 100 });
    expect(v.enterpriseValueCr).toBeCloseTo((100 * 1.05) / (0.1 - 0.05), 8); // 2,100
  });

  it("fades growth linearly from the first year to the terminal rate", () => {
    // Growth 20%, 12.5%, 5%: FCF 120, 135, 141.75; terminal value 141.75 × 1.05 ÷ 7% = 2,126.25.
    const v = dcfEnterpriseValue({ discountRatePct: 12, terminalGrowthPct: 5, years: 3, initialGrowthPct: 20, baseFcfCr: 100 });
    expect(v.presentValueOfForecastCr).toBeCloseTo(315.65888, 4);
    expect(v.presentValueOfTerminalCr).toBeCloseTo(1513.42275, 4);
    expect(v.enterpriseValueCr).toBeCloseTo(1829.08163, 4);
    expect(dcfEnterpriseValue({ discountRatePct: 12, terminalGrowthPct: 5, years: 1, initialGrowthPct: 10, baseFcfCr: 100 }).enterpriseValueCr).toBeCloseTo(1571.42857, 4);
  });

  it("rejects impossible assumptions", () => {
    const a = { discountRatePct: 10, terminalGrowthPct: 10, years: 10, initialGrowthPct: 10, baseFcfCr: 100 };
    expect(() => dcfEnterpriseValue(a)).toThrow(RangeError);
    expect(() => dcfEnterpriseValue({ ...a, terminalGrowthPct: 5, years: 0 })).toThrow(RangeError);
    expect(() => dcfEnterpriseValue({ ...a, terminalGrowthPct: 5, years: 2.5 })).toThrow(RangeError);
  });

  it("reverse DCF recovers the growth that produced a value", () => {
    const a = { discountRatePct: 12, terminalGrowthPct: 5, years: 10, baseFcfCr: 100 };
    for (const g of [-10, 0, 7.5, 17, 45]) {
      const ev = dcfEnterpriseValue({ ...a, initialGrowthPct: g }).enterpriseValueCr;
      expect(impliedInitialGrowth(ev, a)).toBeCloseTo(g, 6);
    }
    expect(impliedInitialGrowth(1e12, a)).toBeNull(); // needs more than 100% a year
    expect(impliedInitialGrowth(0, a)).toBeNull();
    expect(impliedInitialGrowth(1000, { ...a, baseFcfCr: -5 })).toBeNull();
  });

  const inputs = (over: Partial<DcfInputs> = {}): DcfInputs => ({
    fcfHistoryCr: [10, 20, 30, 60, 90], revenueCagr5yPct: 35, revenueCagr3yPct: 30, netDebtCr: 100, shares: 1e8, price: 100, marketEvCr: null, ...over,
  });

  it("runs on the 3-year average FCF with growth from revenue CAGR, bounded to 0–20%", () => {
    const d = runDcf(inputs());
    expect(d.status).toBe("OK");
    expect(d.assumptions).toEqual({ discountRatePct: 12, terminalGrowthPct: 5, years: 10, initialGrowthPct: 20, baseFcfCr: 60 });
    expect(d.enterpriseValueCr).toBeCloseTo(1624.99563, 4);
    expect(d.equityValueCr).toBeCloseTo(1524.99563, 4);
    expect(d.valuePerShare).toBeCloseTo(152.49956, 4); // ₹ crore × 1e7 ÷ shares
    expect(d.upsidePct).toBeCloseTo(52.49956, 4);
    expect(d.terminalValueSharePct).toBeGreaterThan(0);
    expect(d.terminalValueSharePct).toBeLessThan(100);
    expect(runDcf(inputs({ revenueCagr5yPct: -3 })).assumptions!.initialGrowthPct).toBe(0);
    expect(runDcf(inputs({ revenueCagr5yPct: null, revenueCagr3yPct: 8 })).assumptions!.initialGrowthPct).toBe(8);
    expect(runDcf(inputs({ revenueCagr5yPct: null, revenueCagr3yPct: null })).assumptions!.initialGrowthPct).toBe(0);
    expect(runDcf(inputs(), { discountRatePct: 14, initialGrowthPct: 9 }).assumptions).toMatchObject({ discountRatePct: 14, initialGrowthPct: 9 });
  });

  it("reports the growth the market price implies", () => {
    const model = runDcf(inputs());
    const d = runDcf(inputs({ marketEvCr: model.enterpriseValueCr }));
    expect(d.impliedInitialGrowthPct).toBeCloseTo(20, 6);
  });

  it("refuses when the history cannot support it", () => {
    expect(runDcf(inputs({ fcfHistoryCr: [10, 20, 30, 40] }))).toMatchObject({ status: "INSUFFICIENT_DATA", valuePerShare: null });
    expect(runDcf(inputs({ fcfHistoryCr: [10, 20, null, 40, 50] })).status).toBe("INSUFFICIENT_DATA");
    expect(runDcf(inputs({ fcfHistoryCr: [10, -5, -5, -5, 20] })).reason).toMatch(/negative in 3 or more/);
    expect(runDcf(inputs({ fcfHistoryCr: [50, 60, -100, 10, 20] })).reason).toMatch(/3-year average/);
    expect(runDcf(inputs({ netDebtCr: null })).status).toBe("INSUFFICIENT_DATA");
    expect(runDcf(inputs(), { discountRatePct: 5, terminalGrowthPct: 5 }).reason).toMatch(/must exceed/);
  });

  it("gives no per-share value when net debt exceeds the business value, but shows the arithmetic", () => {
    const d = runDcf(inputs({ netDebtCr: 5000 }));
    expect(d).toMatchObject({ status: "NOT_APPLICABLE", valuePerShare: null, upsidePct: null });
    expect(d.enterpriseValueCr).toBeCloseTo(1624.99563, 4);
    expect(d.equityValueCr).toBeCloseTo(1624.99563 - 5000, 4);
  });
});

describe("point in time", () => {
  it("as of 15 May 2026, Polycab's FY26 and Q4 results were not yet due", () => {
    const v = buildView(polycabBundle(), "2026-05-15");
    expect(v.years.at(-1)!.label).toBe("FY25");
    expect(v.quarters.at(-1)!.label).toBe("Q3 FY26");
    expect(v.ttm).toMatchObject({ label: "TTM to Q3 FY26", source: "quarters" });
    expect(v.ttm!.v.revenue).toBe(6986 + 5906 + 6477 + 7636);
    expect(v.shareholding.at(-1)!.label).toBe("Q4 FY26 (Mar 2026)"); // filed within 21 days
    expect(v.snapshot).toBeNull(); // retrieved in December 2026
    expect(v.pledge).toBeNull();
    expect(v.peers).toBeNull();
  });

  it("counts results from their SEBI LODR deadline: 60 days after the year, 45 after a quarter", () => {
    expect(resultsDeadline("2026-03-31", "FY")).toBe("2026-05-30");
    expect(resultsDeadline("2026-03-31", "Q")).toBe("2026-05-30"); // the fourth quarter comes with the annual results
    expect(resultsDeadline("2025-12-31", "Q")).toBe("2026-02-14");
    expect(resultsDeadline("2025-12-31", "Q", 12)).toBe("2026-03-01"); // a calendar-year company's Q4
    expect(shareholdingDeadline("2026-03-31")).toBe("2026-04-21");
    const b = polycabBundle();
    expect(buildView(b, "2026-05-29").years.at(-1)!.label).toBe("FY25");
    expect(buildView(b, "2026-05-30").years.at(-1)!.label).toBe("FY26");
    expect(buildView(b, "2026-02-13").quarters.at(-1)!.label).toBe("Q2 FY26");
    expect(buildView(b, "2026-02-14").quarters.at(-1)!.label).toBe("Q3 FY26");
  });

  /** Replaces every figure that was not public on `asOf` with nonsense, keeping labels and dates. */
  function corruptFuture(b: FundamentalsBundle, asOf: IsoDate): FundamentalsBundle {
    const scramble = (p: StatementPeriod): StatementPeriod => ({
      ...p,
      values: Object.fromEntries(Object.entries(p.values).map(([k, x]) => [k, x == null ? 123 : x * -7 + 13])) as StatementValues,
    });
    const keep = (p: StatementPeriod, kind: "FY" | "Q") => p.kind === kind && p.periodEnd != null && resultsDeadline(p.periodEnd, kind) <= asOf;
    return {
      ...b,
      annual: b.annual && { ...b.annual, periods: b.annual.periods.map((p) => (keep(p, "FY") ? p : scramble(p))) },
      quarterly: b.quarterly && { ...b.quarterly, periods: b.quarterly.periods.map((p) => (keep(p, "Q") ? p : scramble(p))) },
      snapshot: b.snapshot && { ...b.snapshot, sharesOutstanding: 1, sharesTwoYearsBack: 1e12, dividendCr: 1e9, peMedian5y: 0.1, industryPeMedian: 999 },
      shareholding: b.shareholding && {
        ...b.shareholding,
        quarters: b.shareholding.quarters.map((q) => (q.periodEnd && shareholdingDeadline(q.periodEnd) <= asOf ? q : { ...q, promoterPct: 1, fiiPct: 99 })),
        pledge: { nowPct: 99, quarterAgoPct: 0, yearAgoPct: 0 },
      },
      assetQuality: b.assetQuality && {
        ...b.assetQuality,
        quarters: b.assetQuality.quarters.map((q) => (q.periodEnd && resultsDeadline(q.periodEnd, "Q") <= asOf ? q : { ...q, gnpaPct: 50, carPct: 1, nimPct: -9 })),
      },
      peers: b.peers && { ...b.peers, rows: b.peers.rows.map((r) => ({ ...r, pe: 1, pb: 1 })), median: b.peers.median && { ...b.peers.median, pe: 1 } },
    };
  }

  /** Month-end closes from January 2021 to `asOf`, as an adjusted price history would give them. */
  const closesTo = (asOf: IsoDate): ClosePoint[] => {
    const out: ClosePoint[] = [];
    for (let d: IsoDate = "2021-01-28"; d <= asOf; d = addMonths(d, 1)) out.push({ date: d, close: 1000 + out.length * 75 });
    return out;
  };

  it("no look-ahead: corrupting everything published after the date changes nothing", () => {
    const dates: IsoDate[] = [];
    for (let d: IsoDate = "2023-01-15"; d < "2026-11-29"; d = addMonths(d, 1)) dates.push(d);
    const bundles = [polycabBundle(), realBundle("HDFCBANK"), realBundle("CASTROLIND")];
    let compared = 0;
    for (const b of bundles) {
      for (const asOf of dates) {
        const opts: FundamentalOptions = { asOf, price: { close: 2500, date: asOf }, corporateActions: [], priceHistory: closesTo(asOf) };
        const honest = analyzeFundamentals(b, opts);
        const tampered = analyzeFundamentals(corruptFuture(b, asOf), opts);
        expect(tampered, `${b.symbol} as of ${asOf}`).toEqual(honest);
        compared++;
      }
    }
    expect(compared).toBe(3 * dates.length);
  });

  it("a price from well before the data was retrieved gets the view of its own date", () => {
    const past = analyzeFundamentals(polycabBundle(), { price: { close: 6000, date: "2026-05-15" }, corporateActions: [] });
    expect(past).toMatchObject({ asOf: "2026-05-15", latestFiscalYear: "FY25", latestQuarter: "Q3 FY26" });
    expect(past.metrics.marketCapCr!.value).toBeNull(); // the share count was retrieved in December
    expect(past.metrics.pe!.value).toBeCloseTo(6000 / (48.31 + 39.36 + 45.54 + 41.3), 6); // TTM EPS to Q3 FY26: 174.51
    const current = analyzeFundamentals(polycabBundle(), { price: { close: 7349, date: "2026-11-29" }, corporateActions: [] });
    expect(current).toMatchObject({ asOf: null, latestFiscalYear: "FY26" }); // 7 days before retrieval: current
  });

  it("the trailing year falls back to the latest fiscal year when four public quarters are not available", () => {
    const v = buildView(polycabBundle(), "2024-03-01"); // the first quarter in the data (Dec 2023) is due 14 Feb 2024
    expect(v.quarters.map((q) => q.label)).toEqual(["Q3 FY24"]);
    expect(v.ttm).toMatchObject({ label: "FY23", source: "fiscal-year" });
  });
});

describe("own P/E band", () => {
  /** Two closes a month; only the month's last close counts. P/E uses the EPS public at each month end. */
  const closes: ClosePoint[] = [];
  for (let m = 0; m < 30; m++) {
    const month = addMonths("2023-01-01", m).slice(0, 7);
    closes.push({ date: `${month}-15`, close: 1 }, { date: `${month}-28`, close: 100 + 10 * m });
  }
  const timeline = [
    { availableFrom: "2023-01-01", eps: 10, label: "FY22" },
    { availableFrom: "2024-05-30", eps: 20, label: "FY24" },
  ];

  it("median, range and percentile of month-end P/E, switching EPS on its publication date", () => {
    // P/E 10…26 to May 2024 (EPS 10), then 13.5…19.5 (EPS 20).
    expect(peBand(closes, timeline)).toEqual({ months: 30, median: 17, min: 10, max: 26, current: 19.5, percentile: expect.closeTo(76.6667, 3) });
  });

  it("aligns statement EPS to the price's share basis", () => {
    expect(peBand(closes, timeline, 0.5).current).toBeCloseTo(39, 9); // after a 1:1 bonus the old EPS halves
  });

  it("skips months before any earnings or with losses, and needs 24 months for a band", () => {
    const b = peBand(closes, [{ availableFrom: "2024-01-01", eps: -5, label: "FY23" }, { availableFrom: "2024-05-30", eps: 20, label: "FY24" }]);
    expect(b).toEqual({ months: 13, median: null, min: null, max: null, current: 19.5, percentile: null });
  });

  it("the earnings timeline takes fiscal-year EPS at its deadline, then trailing EPS from four straight quarters", () => {
    const q = (label: string, periodEnd: string, eps: number): StatementPeriod => ({ ...fy(label, periodEnd, { eps }), kind: "Q" });
    const quarterly = (periods: StatementPeriod[]) => ({ ...syntheticBundle([]).annual!, frequency: "QUARTERLY" as const, periods });
    const years = [fy("FY24", "2024-03-31", { eps: 10 }), fy("FY25", "2025-03-31", { eps: 12 }), fy("FY26", "2026-03-31", { eps: 14 })];
    const four = [q("Q1 FY26", "2025-06-30", 3), q("Q2 FY26", "2025-09-30", 3), q("Q3 FY26", "2025-12-31", 4), q("Q4 FY26", "2026-03-31", 4)];
    const t = earningsTimeline(buildView(syntheticBundle(years, { quarterly: quarterly(four) })));
    expect(t).toEqual([
      { availableFrom: "2024-05-30", eps: 10, label: "FY24" },
      { availableFrom: "2025-05-30", eps: 12, label: "FY25" },
      { availableFrom: "2026-05-30", eps: 14, label: "FY26" },
      { availableFrom: "2026-05-30", eps: 14, label: "TTM to Q4 FY26" },
    ]);
    const gap = earningsTimeline(buildView(syntheticBundle(years, { quarterly: quarterly([four[0]!, four[2]!, four[3]!]) })));
    expect(gap.map((p) => p.label)).toEqual(["FY24", "FY25", "FY26"]);
  });
});

describe("per-share basis", () => {
  const bonus = { exDate: "2025-08-26", adjustmentFactor: 0.5, actionType: "BONUS" };

  it("converts per-share figures across bonus issues and splits, in either direction", () => {
    expect(perShareBasisFactor("2025-01-01", "2026-01-01", [bonus])).toBe(0.5);
    expect(perShareBasisFactor("2026-01-01", "2025-01-01", [bonus])).toBe(2);
    expect(perShareBasisFactor("2025-08-26", "2026-01-01", [bonus])).toBe(1); // already on the new basis
    expect(perShareBasisFactor("2025-01-01", "2025-08-26", [bonus])).toBe(0.5); // effective on the ex-date
    expect(perShareBasisFactor("2025-01-01", "2025-08-25", [bonus])).toBe(1);
    const split = { exDate: "2025-10-01", adjustmentFactor: 0.2, actionType: "SPLIT" };
    expect(perShareBasisFactor("2025-01-01", "2026-01-01", [bonus, split])).toBeCloseTo(0.1, 12);
  });

  it("ignores actions that do not change the share count", () => {
    expect(perShareBasisFactor("2025-01-01", "2026-01-01", [{ exDate: "2025-06-01", adjustmentFactor: 0.97, actionType: "DIVIDEND" }])).toBe(1);
    expect(perShareBasisFactor("2025-01-01", "2026-01-01", [{ exDate: "2025-06-01", adjustmentFactor: 1, actionType: "BONUS" }])).toBe(1);
  });

  it("core EPS removes exceptional items net of tax", () => {
    expect(coreEps({ eps: 37.5, pat: 375, pbt: 500, tax: 125, exceptionalItems: 100 })).toBeCloseTo(30, 9);
    expect(coreEps({ eps: 37.5, pat: 375, pbt: 500, tax: 125, exceptionalItems: 0 })).toBe(37.5);
    expect(coreEps({ eps: -2, pat: -20, pbt: -15, tax: 0, exceptionalItems: 30 })).toBeCloseTo(-5, 9); // a gain hid a bigger loss
    expect(coreEps({ eps: 1, pat: 0, pbt: 0, tax: 0, exceptionalItems: 5 })).toBeNull();
  });
});
