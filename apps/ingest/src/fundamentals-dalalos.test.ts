import { decodeBundlePayload, type ToolCaller } from "@fd/data";
import { DEMO_DALALOS_KEY, fakeDalalosFetch, fakeDalalosMcp, type FakeDalalosMcpOptions } from "@fd/data/fixtures/dalalos";
import { openDb, readFundamentalReads, schema, type BundleMeta, type DbHandle, type FundamentalRead } from "@fd/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  creditBudget, dalalosDue, dalalosOrder, DALALOS_READER_VERSION, DALALOS_RUN_KIND, DALALOS_SOURCE, istMonthStart, newerResultsDue, runDalalosFundamentals,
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

  it("counts the MCP and REST allowances apart", () => {
    const runs = [run("2026-12-05T15:00:00Z", 50, { mcpCredits: 60, quotaExhausted: 1 })];
    expect(creditBudget(runs, NOW, 50)).toMatchObject({ allowance: 0, exhausted: true });
    expect(creditBudget(runs, NOW, 500, "mcp")).toMatchObject({ allowance: 20, spentThisMonth: 60, exhausted: false }); // 440 / 22
  });
});

describe("which companies DalalOS reads", () => {
  it("knows when the next quarter's results should be out", () => {
    expect(newerResultsDue("2026-09-30", "2026-12-10")).toBe(false); // the December quarter: 1 March 2027
    expect(newerResultsDue("2026-09-30", "2027-02-28")).toBe(false);
    expect(newerResultsDue("2026-09-30", "2027-03-01")).toBe(true);
    expect(newerResultsDue("2026-06-30", "2026-12-10")).toBe(true); // the September quarter: 29 November
    expect(newerResultsDue("2025-12-31", "2026-05-29")).toBe(false); // the March quarter: 30 May
    expect(newerResultsDue("2025-12-31", "2026-05-30")).toBe(true);
    expect(newerResultsDue(null, "2026-12-10")).toBe(true);
  });

  it("reads a company that has no results or outdated ones, whichever source they came from", () => {
    expect(dalalosDue(undefined, undefined, NOW)).toBe(true);
    expect(dalalosDue(undefined, meta("STOCKSCANS_MCP", "2026-09-30"), NOW)).toBe(false);
    expect(dalalosDue(undefined, meta("STOCKSCANS_MCP", "2026-06-30"), NOW)).toBe(true);
    expect(dalalosDue(read("X", "stored", 90), meta(DALALOS_SOURCE, "2026-09-30"), NOW)).toBe(false);
    expect(dalalosDue(read("X", "stored", 90), meta(DALALOS_SOURCE, "2026-06-30"), NOW)).toBe(true);
    // its next results were not there at the last look
    expect(dalalosDue(read("X", "stored", 29), meta(DALALOS_SOURCE, "2026-06-30"), NOW)).toBe(false);
    expect(dalalosDue(read("X", "no_data", 29), undefined, NOW)).toBe(false);
    expect(dalalosDue(read("X", "no_data", 30), undefined, NOW)).toBe(true);
    expect(dalalosDue(read("X", "failed", 1), undefined, NOW)).toBe(true);
    expect(dalalosDue(read("X", "stored", 1, 0), meta(DALALOS_SOURCE, "2026-09-30"), NOW)).toBe(true);
  });

  it("reads the focus list first, then the most traded, new companies and outdated ones alike", () => {
    const universe = ["A", "B", "C", "D", "E", "F", "G"];
    const bundles = new Map([
      ["A", meta("STOCKSCANS_MCP", "2026-09-30")],
      ["C", meta(DALALOS_SOURCE, "2026-06-30", 70)],
      ["G", meta(DALALOS_SOURCE, "2026-09-30", 10)],
    ]);
    const reads = new Map([["C", read("C", "stored", 70)], ["G", read("G", "stored", 10)]]);
    expect(dalalosOrder(universe, ["E", "A"], reads, bundles, NOW)).toEqual(["E", "B", "C", "D", "F"]);
    // a bundle from an older reader comes first
    const old = new Map([...reads, ["G", read("G", "stored", 10, DALALOS_READER_VERSION - 1)]]);
    expect(dalalosOrder(universe, [], old, bundles, NOW)[0]).toBe("G");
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
    runDalalosFundamentals(deps, { apiKey: DEMO_DALALOS_KEY, monthlyMcpCredits: 0, fetchFn: fakeDalalosFetch(fetchOpts), minIntervalMs: 0, sleep, ...opts });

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
    const later = await runDalalosFundamentals({ ...deps, now: () => new Date("2026-12-12T15:00:00Z") }, { apiKey: DEMO_DALALOS_KEY, monthlyMcpCredits: 0, fetchFn: fakeDalalosFetch(), minIntervalMs: 0, sleep, symbols: ["DEMOCAB"] });
    expect(later).toMatchObject({ allowance: 0, tried: 0 });
    const runs = await h.db.select().from(schema.ingestionRuns);
    expect(runs.every((x) => x.kind === DALALOS_RUN_KIND)).toBe(true);
  });

  it("stops and raises an alert when DalalOS refuses the key", async () => {
    const r = await runDalalosFundamentals(deps, { apiKey: "isk_wrong", mcpCaller: fakeDalalosMcp({ failStatus: 401 }), fetchFn: fakeDalalosFetch(), minIntervalMs: 0, sleep, symbols: ["DEMOCAB"] });
    expect(r).toMatchObject({ status: "PARTIAL", stopReason: "SOURCE_UNAVAILABLE", stored: 0 });
    const alerts = await h.db.select().from(schema.alertEvents);
    expect(alerts.map((a) => a.title)).toEqual(["DalalOS refused the API key"]);
  });

  describe("with the MCP allowance", () => {
    const both = (mcp: FakeDalalosMcpOptions, opts: Partial<Parameters<typeof runDalalosFundamentals>[1]> = {}) =>
      go({ monthlyMcpCredits: 500, mcpCaller: fakeDalalosMcp(mcp), symbols: ["NOPE", "DEMOCAB", "DEMOTWO"], ...opts }, { unknown: ["NOPE"] });

    it("reads through MCP first and records its credits apart", async () => {
      // ceil(500 / 22) = 23 credits today
      expect(await both({ unknown: ["NOPE"] })).toMatchObject({ status: "SUCCEEDED", mcpAllowance: 23, mcpCredits: 4, credits: 0, stored: 2, noData: 1, tried: 3 });
    });

    it("keeps to the day's share at the price the answers state", async () => {
      // 9 credits today, 4 a company: the third company is left for tomorrow
      const r = await both({ charged: 2 }, { monthlyMcpCredits: 9 * 22, monthlyCredits: 1, symbols: ["DEMOCAB", "DEMOTWO", "NOPE"] });
      expect(r).toMatchObject({ mcpAllowance: 9, mcpCredits: 8, credits: 0, tried: 2, stored: 2 });
    });

    it("goes on with REST when MCP is refused or used up, without an alert", async () => {
      expect(await both({ failStatus: 403 })).toMatchObject({ status: "SUCCEEDED", mcpCredits: 0, credits: 2, stored: 1, alerts: 0 });
      await h.db.delete(schema.ingestionRuns);
      await h.db.delete(schema.fundamentalBundles);
      await h.db.delete(schema.fundamentalReads);
      expect(await both({ failReason: "quota_exceeded" })).toMatchObject({ mcpQuotaExhausted: 1, credits: 2, stored: 1 });
    });

    it("counts a company whose answer cannot be read as failed, never as having no data", async () => {
      const r = await both({ text: "not json" }, { monthlyCredits: 1 });
      expect(r).toMatchObject({ status: "PARTIAL", stopReason: "SOURCE_UNAVAILABLE", failures: 3, noData: 0, stored: 0 });
      expect([...(await readFundamentalReads(h.db, DALALOS_SOURCE)).values()].map((x) => x.outcome)).toEqual(["failed", "failed", "failed"]);
    });

    it("an outage on one company does not stop the next day at the same place", async () => {
      const r = await both({ failStatus: 503 }, { symbols: ["DEMOCAB", "DEMOTWO"] });
      expect(r).toMatchObject({ failures: 1, stored: 1, credits: 2 });
      expect((await readFundamentalReads(h.db, DALALOS_SOURCE)).get("DEMOCAB")?.outcome).toBe("failed");
    });
  });
});
