import { decodeBundlePayload, NseHttpError, type FilingListing, type NseFilingsClient, type ToolCaller } from "@fd/data";
import { manufacturerFilings, nseDateText } from "@fd/data/fixtures/filings";
import { applyClassification, openDb, readBackfill, readBundlePayloads, readFilingsOf, readFinancialPeriods, readPledges, readShareholding, type DbHandle } from "@fd/db";
import { analyzeFundamentals } from "@fd/quant";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestFilings, selectFilings } from "./filings.js";
import type { JobDeps } from "./jobs.js";

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

const X = "https://nsearchives.nseindia.in/corporate/xbrl/";
const NOW = new Date("2026-12-09T03:00:00Z");

const listing = (over: Partial<FilingListing>): FilingListing => ({
  symbol: "TESTCO", format: "INTEGRATED", basis: "CONSOLIDATED", periodStart: null, periodEnd: "2026-09-30", audited: false, filedAt: "2026-10-30T12:00:00.000Z",
  revision: false, xbrl: `${X}x.xml`, ...over,
});

describe("which filings to read", () => {
  it("reads the company's basis for three years of quarters and six fiscal years; a revision replaces its original", () => {
    const ls: FilingListing[] = [];
    for (let y = 2019; y <= 2027; y++) {
      for (const [m, d] of [["03", "31"], ["06", "30"], ["09", "30"], ["12", "31"]] as const) {
        const end = `${m === "03" ? y : y - 1}-${m}-${d}`;
        if (end > "2026-09-30") continue;
        for (const basis of ["CONSOLIDATED", "STANDALONE"] as const) {
          ls.push(listing({ basis, periodEnd: end, audited: m === "03", xbrl: `${X}${basis[0]}${end}.xml`, filedAt: `${end}T00:00:00.000Z` }));
        }
      }
    }
    ls.push(listing({ periodEnd: "2026-06-30", revision: true, xbrl: `${X}C2026-06-30-rev.xml`, filedAt: "2026-09-01T00:00:00.000Z" }));
    const sel = selectFilings(ls);
    expect([sel.basis, sel.fiscalYearEndMonth]).toEqual(["CONSOLIDATED", 3]);
    const read = [...sel.status].filter(([, s]) => s === "PENDING").map(([u]) => u.slice(X.length)).sort();
    expect(read).toEqual([
      // fiscal years (fourth quarters) back to FY21, then every quarter from September 2023
      "C2021-03-31.xml", "C2022-03-31.xml", "C2023-03-31.xml", "C2023-09-30.xml", "C2023-12-31.xml", "C2024-03-31.xml", "C2024-06-30.xml", "C2024-09-30.xml",
      "C2024-12-31.xml", "C2025-03-31.xml", "C2025-06-30.xml", "C2025-09-30.xml", "C2025-12-31.xml", "C2026-03-31.xml", "C2026-06-30-rev.xml", "C2026-09-30.xml",
    ]);
    // the revision's period was first public with the original
    expect(sel.firstFiled.get(`${X}C2026-06-30-rev.xml`)).toBe("2026-06-30T00:00:00.000Z");
  });

  it("falls back to standalone, and reads banks' standalone quarters too", () => {
    const stale = selectFilings([listing({ basis: "CONSOLIDATED", periodEnd: "2023-03-31", xbrl: `${X}c.xml` }), listing({ basis: "STANDALONE", periodEnd: "2026-09-30", xbrl: `${X}s.xml` })]);
    expect([stale.basis, stale.status.get(`${X}c.xml`), stale.status.get(`${X}s.xml`)]).toEqual(["STANDALONE", "SKIPPED", "PENDING"]);
    const bank = selectFilings([
      listing({ basis: "CONSOLIDATED", xbrl: `${X}INTEGRATED_FILING_BANKING_c.xml` }), listing({ basis: "STANDALONE", xbrl: `${X}INTEGRATED_FILING_BANKING_s.xml` }),
      listing({ basis: "STANDALONE", periodEnd: "2023-09-30", xbrl: `${X}BANKING_old_s.xml` }),
    ]);
    expect([...bank.status.values()]).toEqual(["PENDING", "PENDING", "SKIPPED"]);
  });
});

// ---------------------------------------------------------------- the job, against a fake NSE

/** Testco: a March-year manufacturer growing 10% a year, consolidated and standalone results since FY20. */
function testcoFilings(): { listings: { old: unknown[]; integrated: unknown[] }; files: Map<string, string> } {
  const files = new Map<string, string>();
  const old: unknown[] = [];
  const integrated: unknown[] = [];
  for (const basis of ["Consolidated", "Standalone"] as const) {
    for (const f of manufacturerFilings({ symbol: "TESTCO", firstFy: 2020, lastQuarterEnd: "2026-09-30", shares: 50_000_000, basis, scale: basis === "Standalone" ? 0.9 : 1 })) {
      files.set(X + f.name, f.xml);
      const broadcast = `${nseDateText(f.filedOn)} 15:30:00`;
      const audited = f.audited ? "Audited" : "Un-Audited";
      if (f.integrated) {
        integrated.push({ symbol: "TESTCO", qe_Date: nseDateText(f.quarter[1]).toUpperCase(), type: "Integrated Filing- Financials", type_Sub: "Original", consolidated: basis, audited, broadcast_Date: broadcast, xbrl: X + f.name });
      } else {
        old.push({ symbol: "TESTCO", fromDate: nseDateText(f.quarter[0]), toDate: nseDateText(f.quarter[1]), consolidated: basis === "Consolidated" ? "Consolidated" : "Non-Consolidated", audited, broadCastDate: broadcast, xbrl: X + f.name, reInd: "N" });
      }
    }
  }
  return { listings: { old, integrated }, files };
}

function fakeClient(routes: Record<string, unknown>, files: Map<string, string>): NseFilingsClient & { fileCalls: string[] } {
  const stats = { apiCalls: 0, fileCalls: 0, bytes: 0, sessions: 1 };
  const fileCalls: string[] = [];
  return {
    stats,
    fileCalls,
    api: async <T,>(path: string) => {
      stats.apiCalls++;
      const key = Object.keys(routes).find((k) => path.includes(k));
      if (!key) throw new NseHttpError(path, 404);
      return routes[key] as T;
    },
    file: async (url: string) => {
      stats.fileCalls++;
      fileCalls.push(url);
      const body = files.get(url);
      if (body == null) throw new NseHttpError(url, 404);
      return body;
    },
  };
}

describe("filings job", () => {
  const prov = { source: "NSE_PUBLIC_FILES" as const, tool: "test", retrievedAt: "2026-12-08T12:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
  beforeAll(async () => {
    const cls = (symbol: string, name: string) => ({ symbol, name, isin: null, series: "EQ", listingDate: null, faceValue: 10, sector: "Capital Goods", marketCapCategory: "MID" as const, indices: [] });
    await applyClassification(h.db, "2026-12-08", [cls("TESTCO", "Testco Limited"), cls("OTHERCO", "Otherco Limited")], prov);
  });

  it("backfills a company's history, reads the recent filings of all, and assembles its fundamentals", async () => {
    const t = testcoFilings();
    const pledge = { comName: "TESTCO LTD.", shp: "30-Sep-2026", broadcastDt: "20-Oct-2026 11:00:00", percPromoterShares: "2.50", percPromoterHolding: "55.00", percSharesPledged: "1.38", totIssuedShares: "50000000" };
    const client = fakeClient({
      "corporates-financial-results?index=equities&symbol=TESTCO": t.listings.old,
      "integrated-filing-results?index=equities&symbol=TESTCO": { data: t.listings.integrated },
      "corporate-share-holdings-master?index=equities&symbol=TESTCO": [
        { symbol: "TESTCO", date: "31-MAR-2026", pr_and_prgrp: "55.5", public_val: "44.5" },
        { symbol: "TESTCO", date: "30-JUN-2026", pr_and_prgrp: "55.2", public_val: "44.8" },
        { symbol: "TESTCO", date: "14-JUL-2026", pr_and_prgrp: "55.2", public_val: "44.8" }, // event filing between quarters: not kept
      ],
      // recent filings of all companies: none new for TESTCO, one for a company outside the universe
      "integrated-filing-results?index=equities&type=": { data: [{ symbol: "UNLISTED", qe_Date: "30-SEP-2026", type: "Integrated Filing- Financials", consolidated: "Consolidated", xbrl: `${X}u.xml` }], totalCount: 1 },
      "corporates-financial-results?index=equities&period=Quarterly&from_date": [],
      "corporate-share-holdings-master?index=equities&from_date": [{ symbol: "TESTCO", date: "30-SEP-2026", pr_and_prgrp: "55.0", public_val: "45.0" }],
      "corporate-pledgedata?index=equities": { data: [pledge, { ...pledge, comName: "Somebody Else Ltd" }] },
      // Otherco has filed nothing yet
      "corporates-financial-results?index=equities&symbol=OTHERCO": [],
      "integrated-filing-results?index=equities&symbol=OTHERCO": { data: [] },
      "corporate-share-holdings-master?index=equities&symbol=OTHERCO": [],
    }, t.files);
    const logs: string[] = [];
    const deps: JobDeps = { db: h.db, bhavcopy: noCalls, live: noCalls, log: (m) => logs.push(m), now: () => NOW };
    const res = await ingestFilings(deps, { backfill: 5, client });
    expect(res).toMatchObject({ status: "SUCCEEDED", companiesListed: 2, filingsFailed: 0, bundles: 1, pledgeRows: 1, pledgesUnmatched: 1 });

    // what was read: TESTCO's consolidated filings for three years of quarters and six fiscal years (FY21–FY26)
    const stored = await readFilingsOf(h.db, ["TESTCO"]);
    const parsed = stored.filter((f) => f.status === "PARSED");
    expect(parsed.every((f) => f.basis === "CONSOLIDATED")).toBe(true);
    expect(parsed.map((f) => f.periodEnd).sort()[0]).toBe("2021-03-31");
    expect(parsed).toHaveLength(16);
    // skipped filings are stored for the last two years only: here the standalone quarters from December 2024
    const skipped = stored.filter((f) => f.status === "SKIPPED");
    expect(skipped).toHaveLength(stored.length - 16);
    expect(skipped.map((f) => `${f.basis} ${f.periodEnd}`).sort()[0]).toBe("STANDALONE 2024-12-31");
    expect(skipped.every((f) => f.basis === "STANDALONE")).toBe(true);
    expect(skipped).toHaveLength(8);
    expect(client.fileCalls).toHaveLength(16);
    const periods = (await readFinancialPeriods(h.db, ["TESTCO"])).get("TESTCO")!;
    expect(periods.filter((p) => p.kind === "FY").map((p) => p.periodEnd)).toEqual(["2021-03-31", "2022-03-31", "2023-03-31", "2024-03-31", "2025-03-31", "2026-03-31"]);
    expect((await readShareholding(h.db, ["TESTCO"])).get("TESTCO")!.map((s) => s.periodEnd)).toEqual(["2026-03-31", "2026-06-30", "2026-09-30"]);
    expect((await readPledges(h.db, ["TESTCO"])).get("TESTCO")![0]).toMatchObject({ asOf: "2026-09-30", promoterPledgedPct: 2.5 });
    expect((await readBackfill(h.db)).get("TESTCO")?.doneAt).toBeTruthy();
    // the public log carries counts only
    expect(logs.join("\n")).not.toMatch(/TESTCO|OTHERCO/);

    // the bundle feeds the fundamental engine: six years, TTM from four quarters, valuation at a price
    const { bundle, monthEnds } = decodeBundlePayload((await readBundlePayloads(h.db, ["TESTCO"])).get("TESTCO")!);
    expect(monthEnds).toEqual([]);
    expect(bundle.annual!.periods.map((p) => p.label)).toEqual(["FY21", "FY22", "FY23", "FY24", "FY25", "FY26"]);
    expect(bundle.quarterly!.periods.at(-1)!.label).toBe("Sep'26");
    const report = analyzeFundamentals(bundle, { price: { close: 3000, date: "2026-12-08" }, corporateActions: [] });
    expect(report.status).toBe("OK");
    expect(report.trailing).toEqual({ label: "TTM to Sep'26", source: "quarters" });
    expect(report.metrics.revenueCagr5y!.value).toBeCloseTo(10, 0);
    expect(report.metrics.roePct!.value).toBeGreaterThan(5);
    expect(report.metrics.pe!.value).toBeGreaterThan(5);
    expect(report.metrics.promoterPct!.value).toBe(55);
    expect(report.metrics.pledgePct!.value).toBe(2.5);
    expect(report.redFlags.filter((f) => f.severity === "CRITICAL")).toEqual([]);

    // a second run finds nothing new and assembles nothing again
    const again = await ingestFilings(deps, { backfill: 5, client });
    expect(again).toMatchObject({ status: "SUCCEEDED", companiesListed: 0, filingsRead: 0, bundles: 0 });
  });

  it("leaves a filing that cannot be fetched for the next run, and marks a missing one as failed", async () => {
    const broken = fakeClient({
      "integrated-filing-results?index=equities&type=": {
        data: [
          { symbol: "OTHERCO", qe_Date: "30-SEP-2026", type: "Integrated Filing- Financials", consolidated: "Consolidated", broadcast_Date: "08-Dec-2026 10:00:00", xbrl: `${X}INTEGRATED_FILING_INDAS_missing.xml` },
        ],
        totalCount: 1,
      },
      "corporates-financial-results?index=equities&period=Quarterly&from_date": [],
      "corporate-share-holdings-master?index=equities&from_date": [],
      "corporate-pledgedata?index=equities": { data: [] },
    }, new Map());
    const res = await ingestFilings({ db: h.db, bhavcopy: noCalls, live: noCalls, now: () => NOW }, { client: broken });
    expect(res).toMatchObject({ status: "SUCCEEDED", feedFilings: 1, filingsNew: 1, filingsFailed: 1 });
    expect((await readFilingsOf(h.db, ["OTHERCO"])).map((f) => [f.status, f.error])).toEqual([["FAILED", "file not found (404)"]]);
  });
});
