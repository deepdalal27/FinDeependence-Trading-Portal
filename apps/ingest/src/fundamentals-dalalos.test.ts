import { decodeBundlePayload, type ToolCaller } from "@fd/data";
import { DEMO_DALALOS_KEY, fakeDalalosFetch } from "@fd/data/fixtures/dalalos";
import { openDb, readFundamentalReads, schema, type BundleMeta, type DbHandle, type FundamentalRead } from "@fd/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  creditBudget, dalalosDue, dalalosOrder, DALALOS_READER_VERSION, DALALOS_RUN_KIND, DALALOS_SOURCE, freshElsewhere, istMonthStart, runDalalosFundamentals, stockScansPace,
} from "./fundamentals-dalalos.js";
import type { JobDeps } from "./jobs.js";
import { coveredElsewhere } from "./stockscans-sync.js";

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
const NOW = new Date("2026-12-10T15:00:00Z"); // 20:30 IST, 10 December: 22 days left in the month, today included
const read = (symbol: string, outcome: string, daysAgo: number, readerVersion = DALALOS_READER_VERSION): FundamentalRead => ({
  symbol, attemptedAt: new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString(), outcome, readerVersion,
});
const meta = (source: string, latestPeriod: string | null, assembledDaysAgo = 1): BundleMeta => ({
  source, latestPeriod, assembledAt: new Date(NOW.getTime() - assembledDaysAgo * 86_400_000).toISOString(), fingerprint: "x",
});
const run = (startedAt: string, credits: number, extra: Record<string, unknown> = {}) => ({ startedAt, stats: { credits, ...extra } });

describe("DalalOS credits", () => {
  it("spreads what is left of the month evenly over the days left", () => {
    expect(istMonthStart(NOW)).toBe("2026-11-30T18:30:00.000Z");
    expect(creditBudget([], NOW, 50)).toMatchObject({ allowance: 3, spentThisMonth: 0 }); // ceil(50 / 22)
    expect(creditBudget([run("2026-12-01T15:00:00Z", 2), run("2026-12-02T15:00:00Z", 2)], NOW, 50)).toMatchObject({ allowance: 3, spentThisMonth: 4 }); // ceil(46 / 22)
    // already spent today
    expect(creditBudget([run("2026-12-10T14:00:00Z", 2)], NOW, 50).allowance).toBe(1);
    // the month used up, or DalalOS said so
    expect(creditBudget([run("2026-12-05T15:00:00Z", 50)], NOW, 50).allowance).toBe(0);
    expect(creditBudget([run("2026-12-05T15:00:00Z", 1, { quotaExhausted: 1 })], NOW, 50)).toMatchObject({ allowance: 0, exhausted: true });
    // the last day may use everything left
    expect(creditBudget([run("2026-12-05T15:00:00Z", 40)], new Date("2026-12-31T15:00:00Z"), 50).allowance).toBe(10);
  });

  it("measures the StockScans sync's pace", () => {
    expect(stockScansPace([])).toBe(0);
    expect(stockScansPace([{ stats: { stored: 60, unchanged: 5, kept: 2, noData: 3 } }, { stats: { stored: 70 } }])).toBe(20);
  });
});

describe("which companies DalalOS reads", () => {
  it("follows its refresh rules", () => {
    expect(dalalosDue(undefined, NOW)).toBe(true);
    expect(dalalosDue(read("X", "stored", 59), NOW)).toBe(false);
    expect(dalalosDue(read("X", "stored", 60), NOW)).toBe(true);
    expect(dalalosDue(read("X", "no_data", 29), NOW)).toBe(false);
    expect(dalalosDue(read("X", "failed", 1), NOW)).toBe(true);
    expect(dalalosDue(read("X", "stored", 1, 0), NOW)).toBe(true);
  });

  it("skips companies another source has fresh results for", () => {
    expect(freshElsewhere(meta("STOCKSCANS_MCP", "2026-09-30"), "2026-12-10")).toBe(true);
    expect(freshElsewhere(meta("STOCKSCANS_MCP", "2025-12-31"), "2026-12-10")).toBe(false);
    expect(freshElsewhere(meta(DALALOS_SOURCE, "2026-09-30"), "2026-12-10")).toBe(false);
    expect(freshElsewhere(undefined, "2026-12-10")).toBe(false);
  });

  it("reads the focus list first, leaves the next companies to StockScans, and refreshes its own bundles", () => {
    const universe = ["A", "B", "C", "D", "E", "F", "G"];
    const bundles = new Map([
      ["A", meta("STOCKSCANS_MCP", "2026-09-30")], // fresh elsewhere: never
      ["F", meta(DALALOS_SOURCE, "2026-06-30", 70)],
      ["G", meta(DALALOS_SOURCE, "2026-09-30", 10)],
    ]);
    const reads = new Map([["F", read("F", "stored", 70)], ["G", read("G", "stored", 10)]]);
    expect(dalalosOrder(universe, ["E", "A"], reads, bundles, NOW, 2)).toEqual(["E", "D", "F", "B", "C"]);
    expect(dalalosOrder(universe, [], reads, bundles, NOW, 0)).toEqual(["B", "C", "D", "E", "F"]);
    // a bundle from an older reader comes first
    const old = new Map([...reads, ["G", read("G", "stored", 10, DALALOS_READER_VERSION - 1)]]);
    expect(dalalosOrder(universe, [], old, bundles, NOW, 0)[0]).toBe("G");
  });

  it("the StockScans sync leaves alone companies another source stored lately", () => {
    const bundles = new Map([
      ["A", meta(DALALOS_SOURCE, "2026-09-30", 2)],
      ["B", meta(DALALOS_SOURCE, "2026-09-30", 20)],
      ["C", meta("STOCKSCANS_MCP", "2026-09-30", 1)],
      ["D", meta(DALALOS_SOURCE, "2026-09-30", 5)],
    ]);
    expect([...coveredElsewhere(bundles, new Set(["D"]), NOW)].sort()).toEqual(["A"]);
  });
});

describe("the DalalOS job", () => {
  let h: DbHandle;
  let deps: JobDeps;
  const sleep = async () => undefined;
  beforeAll(async () => {
    h = await openDb({ url: null, dataDir: "memory" });
    deps = { db: h.db, bhavcopy: noCalls, live: noCalls, log: () => undefined, now: () => NOW };
    await h.db.insert(schema.instruments).values(["DEMOCAB", "DEMOTWO", "NOPE"].map((symbol) => ({
      exchange: "NSE" as const, symbol, series: "EQ", name: `${symbol} Ltd`, isin: null, source: "TEST", tool: "test", retrievedAt: NOW.toISOString(),
    })));
  }, 60_000);
  afterAll(async () => h?.close());
  beforeEach(async () => {
    await h.db.delete(schema.fundamentalBundles);
    await h.db.delete(schema.fundamentalReads);
    await h.db.delete(schema.alertEvents);
    await h.db.delete(schema.ingestionRuns);
  });
  const go = (opts: Partial<Parameters<typeof runDalalosFundamentals>[1]> = {}, fetchOpts: Parameters<typeof fakeDalalosFetch>[0] = {}) =>
    runDalalosFundamentals(deps, { apiKey: DEMO_DALALOS_KEY, fetchFn: fakeDalalosFetch(fetchOpts), minIntervalMs: 0, sleep, ...opts });

  it("does nothing without a key", async () => {
    expect(await runDalalosFundamentals(deps, { apiKey: null })).toMatchObject({ skipped: "no key" });
  });

  it("stores a bundle within today's credits and records what it used", async () => {
    const r = await go({ symbols: ["NOPE", "DEMOCAB", "DEMOTWO"] }, { unknown: ["NOPE"] });
    // ceil(50 / 22) = 3 credits today: the unknown company costs none, DEMOCAB two, and one is not enough for DEMOTWO
    expect(r).toMatchObject({ status: "SUCCEEDED", allowance: 3, credits: 2, stored: 1, noData: 1, tried: 2 });
    const [row] = await h.db.select().from(schema.fundamentalBundles);
    expect(row!.source).toBe(DALALOS_SOURCE);
    const b = decodeBundlePayload(row!.payload).bundle;
    expect(b.annual!.periods.at(-1)!.values.revenue).toBe(2400);
    const reads = await readFundamentalReads(h.db, DALALOS_SOURCE);
    expect([reads.get("NOPE")?.outcome, reads.get("DEMOCAB")?.outcome, reads.has("DEMOTWO")]).toEqual(["no_data", "stored", false]);
    // the same day again: today's share is used
    expect(await go({ symbols: ["DEMOTWO"] })).toMatchObject({ allowance: 1, tried: 0 });
  });

  it("keeps another source's bundle with later results", async () => {
    await h.db.insert(schema.fundamentalBundles).values({
      symbol: "DEMOCAB", assembledAt: "2026-01-01T00:00:00.000Z", fingerprint: "s", basis: "CONSOLIDATED", layout: "INDUSTRIAL",
      latestPeriod: "2026-12-31", payload: "x", bytes: 1, source: "STOCKSCANS_MCP",
    });
    // latest period 2026-12-31 is "fresh elsewhere", so only an explicit, forced read gets here
    const r = await go({ symbols: ["DEMOCAB"], force: true });
    expect(r).toMatchObject({ kept: 1, stored: 0 });
    const [row] = await h.db.select().from(schema.fundamentalBundles);
    expect(row!.source).toBe("STOCKSCANS_MCP");
  });

  it("stops for the month when DalalOS says the credits are used up", async () => {
    const r = await go({ symbols: ["DEMOCAB"] }, { failWith: { status: 402, reasonCode: "quota_exceeded" } });
    expect(r).toMatchObject({ quotaExhausted: 1, stored: 0 });
    const later = await runDalalosFundamentals({ ...deps, now: () => new Date("2026-12-12T15:00:00Z") }, { apiKey: DEMO_DALALOS_KEY, fetchFn: fakeDalalosFetch(), minIntervalMs: 0, sleep, symbols: ["DEMOCAB"] });
    expect(later).toMatchObject({ allowance: 0, tried: 0 });
    const runs = await h.db.select().from(schema.ingestionRuns);
    expect(runs.every((x) => x.kind === DALALOS_RUN_KIND)).toBe(true);
  });

  it("stops and raises an alert when DalalOS refuses the key", async () => {
    const r = await runDalalosFundamentals(deps, { apiKey: "isk_wrong", fetchFn: fakeDalalosFetch(), minIntervalMs: 0, sleep, symbols: ["DEMOCAB"] });
    expect(r).toMatchObject({ status: "PARTIAL", stopReason: "SOURCE_UNAVAILABLE", stored: 0 });
    const alerts = await h.db.select().from(schema.alertEvents);
    expect(alerts.map((a) => a.title)).toEqual(["DalalOS refused the API key"]);
  });
});
