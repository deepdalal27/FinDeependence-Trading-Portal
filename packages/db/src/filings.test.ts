import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type DbHandle } from "./client.js";
import {
  bundleSources, markBackfill, markFiling, readBackfill, readBundlePayloads, readBundleStates, readFilingsOf, readFinancialPeriods, readMonthEndCloses,
  readPendingFilings, readPledges, readShareholding, recordFilings, upsertBundles, upsertFinancialPeriods, upsertPledges, upsertShareholding,
  type FilingInput, type FinancialPeriodInput,
} from "./filings.js";
import { upsertCorporateActions, upsertDailyBars } from "./repo.js";

let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

const X = "https://nsearchives.nseindia.in/corporate/xbrl/";
const filing = (over: Partial<FilingInput> = {}): FilingInput => ({
  symbol: "TESTCO", format: "INTEGRATED", basis: "CONSOLIDATED", periodStart: null, periodEnd: "2026-09-30", audited: false, revision: false,
  filedAt: "2026-10-30T12:00:00.000Z", xbrlUrl: `${X}A.xml`, status: "PENDING", ...over,
});
const period = (over: Partial<FinancialPeriodInput> = {}): FinancialPeriodInput => ({
  symbol: "TESTCO", basis: "CONSOLIDATED", kind: "Q", periodStart: "2026-07-01", periodEnd: "2026-09-30", layout: "INDUSTRIAL", fiscalYearEnd: "2027-03-31",
  filedAt: "2026-10-30T12:00:00.000Z", xbrlUrl: `${X}A.xml`, values: { revenue: 1000, pat: 130 }, extra: { shares: 50_000_000 }, ...over,
});

describe("filings storage", () => {
  it("records listed filings once; a skipped filing becomes pending when wanted again", async () => {
    expect(await recordFilings(h.db, [filing(), filing({ xbrlUrl: `${X}B.xml`, basis: "STANDALONE", status: "SKIPPED" })], "00000000-0000-4000-8000-000000000001")).toBe(2);
    expect(await recordFilings(h.db, [filing({ status: "SKIPPED" })], "00000000-0000-4000-8000-000000000002")).toBe(0);
    let rows = await readFilingsOf(h.db, ["TESTCO"]);
    expect(rows.map((r) => [r.xbrlUrl.slice(-5), r.status])).toEqual([["A.xml", "PENDING"], ["B.xml", "SKIPPED"]]);
    await recordFilings(h.db, [filing({ xbrlUrl: `${X}B.xml`, basis: "STANDALONE", status: "PENDING" })], null);
    rows = await readFilingsOf(h.db, ["TESTCO"]);
    expect(rows.map((r) => r.status)).toEqual(["PENDING", "PENDING"]);

    const pending = await readPendingFilings(h.db, { symbols: ["TESTCO"] });
    expect(pending).toHaveLength(2);
    await markFiling(h.db, pending[0]!.id, "PARSED", { layout: "INDUSTRIAL" });
    await markFiling(h.db, pending[1]!.id, "FAILED", { error: "file not found (404)" });
    expect(await readPendingFilings(h.db)).toEqual([]);
    expect((await readFilingsOf(h.db, ["TESTCO"])).map((r) => [r.status, r.error, r.layout])).toEqual([["PARSED", null, "INDUSTRIAL"], ["FAILED", "file not found (404)", null]]);
    // a parsed filing is not reset by a later listing
    await recordFilings(h.db, [filing()], null);
    expect((await readFilingsOf(h.db, ["TESTCO"]))[0]!.status).toBe("PARSED");
    await recordFilings(h.db, [filing({ xbrlUrl: `${X}C.xml`, filedAt: "2026-01-01T00:00:00.000Z" })], null);
    expect((await readPendingFilings(h.db, { filedSince: "2026-06-01T00:00:00.000Z" })).length).toBe(0);
    expect((await readPendingFilings(h.db, { filedSince: "2025-06-01T00:00:00.000Z" })).length).toBe(1);
  });

  it("upserts statement periods; a revision replaces the values and keeps the first filing time", async () => {
    await upsertFinancialPeriods(h.db, [period()], null);
    await upsertFinancialPeriods(h.db, [period({ filedAt: "2026-11-05T12:00:00.000Z", xbrlUrl: `${X}A2.xml`, values: { revenue: 1010, pat: 131 } })], null);
    const [p] = (await readFinancialPeriods(h.db, ["TESTCO"])).get("TESTCO")!;
    expect(p).toMatchObject({ kind: "Q", periodEnd: "2026-09-30", xbrlUrl: `${X}A2.xml`, values: { revenue: 1010, pat: 131 }, extra: { shares: 50_000_000 } });
    expect(new Date(p!.filedAt!).toISOString()).toBe("2026-10-30T12:00:00.000Z");
  });

  it("upserts shareholding without erasing values a later source lacks, and leaves unchanged rows alone", async () => {
    await upsertShareholding(h.db, [{ symbol: "TESTCO", periodEnd: "2026-09-30", filedAt: null, promoterPct: 54, publicPct: 46, fiiPct: 20, xbrlUrl: null }], null);
    const before = (await readShareholding(h.db, ["TESTCO"])).get("TESTCO")![0]!;
    const sources1 = await bundleSources(h.db);
    await upsertShareholding(h.db, [{ symbol: "TESTCO", periodEnd: "2026-09-30", filedAt: null, promoterPct: 54, publicPct: 46, xbrlUrl: `${X}SHP.xml` }], null);
    expect((await readShareholding(h.db, ["TESTCO"])).get("TESTCO")![0]).toEqual(before); // same figures: not rewritten
    expect(await bundleSources(h.db)).toEqual(sources1);
    await upsertShareholding(h.db, [{ symbol: "TESTCO", periodEnd: "2026-09-30", filedAt: null, promoterPct: 53.5, publicPct: 46.5, xbrlUrl: null }], null);
    expect((await readShareholding(h.db, ["TESTCO"])).get("TESTCO")![0]).toMatchObject({ promoterPct: 53.5, publicPct: 46.5, fiiPct: 20 });
    expect((await bundleSources(h.db)).get("TESTCO")).not.toBe(sources1.get("TESTCO"));
  });

  it("keeps a pledge row per shareholding date; its retrieval time moves only when the figures change", async () => {
    const row = { symbol: "TESTCO", asOf: "2026-09-30", promoterPledgedPct: 8, promoterPct: 54, allPledgedPct: 4.3, totalShares: 50_000_000, filedAt: null };
    await upsertPledges(h.db, [row], "2026-12-01T00:00:00.000Z", null);
    await upsertPledges(h.db, [row], "2026-12-02T00:00:00.000Z", null);
    expect(new Date((await readPledges(h.db, ["TESTCO"])).get("TESTCO")![0]!.retrievedAt).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    await upsertPledges(h.db, [{ ...row, promoterPledgedPct: 9 }], "2026-12-03T00:00:00.000Z", null);
    expect((await readPledges(h.db, ["TESTCO"])).get("TESTCO")![0]).toMatchObject({ promoterPledgedPct: 9 });
  });

  it("fingerprints each company's inputs, including bonus issues and splits", async () => {
    const a = (await bundleSources(h.db)).get("TESTCO");
    const prov = { source: "NSE_BHAVCOPY_MCP" as const, tool: "t", retrievedAt: "2026-12-01T00:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
    await upsertCorporateActions(h.db, [{ symbol: "TESTCO", exDate: "2026-11-20", actionType: "BONUS", purpose: "Bonus 1:1", adjustmentFactor: 0.5, provenance: prov }]);
    expect((await bundleSources(h.db)).get("TESTCO")).not.toBe(a);
    expect((await bundleSources(h.db)).has("NOFILINGS")).toBe(false);
  });

  it("stores bundles and the backfill's progress", async () => {
    await upsertBundles(h.db, [{ symbol: "TESTCO", assembledAt: "2026-12-09T03:00:00.000Z", fingerprint: "f1", basis: "CONSOLIDATED", layout: "INDUSTRIAL", latestPeriod: "2026-09-30", payload: "abc" }], null);
    await upsertBundles(h.db, [{ symbol: "TESTCO", assembledAt: "2026-12-10T03:00:00.000Z", fingerprint: "f2", basis: "CONSOLIDATED", layout: "INDUSTRIAL", latestPeriod: "2026-09-30", payload: "abcd" }], null);
    expect((await readBundleStates(h.db)).get("TESTCO")?.fingerprint).toBe("f2");
    expect(await readBundlePayloads(h.db, ["TESTCO", "OTHER"])).toEqual(new Map([["TESTCO", "abcd"]]));
    await markBackfill(h.db, "TESTCO", { listedAt: "2026-12-09T03:00:00.000Z", filings: 40 });
    await markBackfill(h.db, "TESTCO", { doneAt: "2026-12-09T03:05:00.000Z" });
    const b = (await readBackfill(h.db)).get("TESTCO")!;
    expect([b.filings, !!b.listedAt, !!b.doneAt, b.error]).toEqual([40, true, true, null]);
  });

  it("reads the last close of each month, as traded", async () => {
    const prov = { source: "NSE_BHAVCOPY_MCP" as const, tool: "t", retrievedAt: "2026-12-01T00:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
    const bar = (date: string, close: number, series = "EQ") => ({
      symbol: "TESTCO", series, date, open: close, high: close, low: close, close, prevClose: null, last: null, volume: 1, tradedValue: null, vwap: null, deliveryQty: null, provenance: prov,
    });
    await upsertDailyBars(h.db, [bar("2026-09-29", 100), bar("2026-09-30", 101), bar("2026-10-30", 110), bar("2026-11-02", 111), bar("2026-11-27", 120), bar("2026-11-30", 5, "N1")]);
    expect((await readMonthEndCloses(h.db, ["TESTCO"], "2026-01-01")).get("TESTCO")).toEqual([
      { date: "2026-09-30", close: 101 }, { date: "2026-10-30", close: 110 }, { date: "2026-11-27", close: 120 },
    ]);
  });
});
