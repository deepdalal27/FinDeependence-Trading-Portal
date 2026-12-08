import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countRows, getWatermark, openDb, readCorporateActions, readDailyBars, schema, type DbHandle } from "@fd/db";
import type { ToolCaller } from "@fd/data";
import { eq } from "drizzle-orm";
import fx from "../../../packages/data/src/__fixtures__/nse-bhavcopy.json" with { type: "json" };
import liveFx from "../../../packages/data/src/__fixtures__/nse-live.json" with { type: "json" };
import { ingestBreadth, ingestIndices, ingestLiveSnapshot, ingestStockHistory, missingRanges } from "./jobs.js";

class Fake implements ToolCaller {
  calls: string[] = [];
  constructor(readonly serverId: string, private h: Record<string, (a: Record<string, unknown>) => unknown>) {}
  async callTool(name: string, args: Record<string, unknown>) {
    this.calls.push(name);
    const f = this.h[name];
    return f ? { text: JSON.stringify(f(args)), isError: false } : { text: "nope", isError: true };
  }
}

const bhavcopy = new Fake("nse-bhavcopy", {
  get_cache_status: () => fx.get_cache_status,
  get_index_history: (a) => (a.indexName === "Nifty 50" ? fx.nifty_recent : { index: String(a.indexName), data: [] }),
  get_stock_history: (a) => (a.symbol === "HDFCBANK" ? fx.hdfcbank_bonus_window : { symbol: String(a.symbol), data: [] }),
  get_corporate_actions: (a) =>
    a.symbol === "HDFCBANK"
      ? { symbol: "HDFCBANK", actions: [{ exDate: "2025-08-26", actionType: "BONUS", purpose: "Bonus 1:1", adjustmentFactor: 0.5 }] }
      : { symbol: String(a.symbol), actions: [] },
});
const live = new Fake("nse-live", {
  cm_get_live_indices: () => liveFx.derivatives_indices,
  cm_get_equity_stocks: (a) => ({
    updatedAt: "2026-12-06T11:00:00Z",
    // A listed stock without a traded price (the feed sends null for some, seen 8 Dec 2026).
    stocks: String(a.symbolFilter) === "R" ? [liveFx.reliance_quote.stock] : String(a.symbolFilter) === "Z" ? [{ symbol: "ZNOPRICE", series: "EQ", lastTradedPrice: null }] : [],
  }),
});

let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

describe("ingestion jobs (fake MCP servers, real database)", () => {
  it("indices: stores bars, records an unknown index as an issue, and finishes PARTIAL-free", async () => {
    const res = await ingestIndices({ db: h.db, bhavcopy, live }, ["Nifty 50", "Nifty Unknown"], 1);
    expect(res.status).toBe("SUCCEEDED");
    expect((await countRows(h.db)).indexBars).toBe(3);
    const issues = await h.db.select().from(schema.dataQualityIssues);
    expect(issues.map((i) => i.code)).toEqual(expect.arrayContaining(["VOLUME_NOT_PUBLISHED", "NO_DATA"]));
  });

  it("indices: a history shorter than asked is stored, noted once, and the older range is not asked again", async () => {
    const short = new Fake("nse-bhavcopy", {
      get_cache_status: () => fx.get_cache_status,
      get_index_history: (a) =>
        String(a.endDate) >= "2026-01-01" ? { ...fx.nifty_recent, index: "Nifty Short" } : { error: `No data for index 'Nifty Short' between 2024-12-01 and 2025-12-01` },
    });
    const deps = { db: h.db, bhavcopy: short, live };
    const first = await ingestIndices(deps, ["Nifty Short"], 5);
    expect(first).toMatchObject({ status: "SUCCEEDED", indices: 1, bars: 3 });
    expect(await getWatermark(h.db, "index_bars", "Nifty Short")).toMatchObject({ earliestDate: "2021-12-06", latestDate: "2026-12-04" });
    const notes = (await h.db.select().from(schema.dataQualityIssues)).filter((i) => i.key === "Nifty Short").map((i) => i.code);
    expect(notes).toContain("HISTORY_STARTS_LATER");
    expect(notes).not.toContain("FETCH_FAILED");

    const calls = short.calls.length;
    await ingestIndices(deps, ["Nifty Short"], 5);
    expect(short.calls.length - calls).toBe(1); // only the cache status: nothing is missing
  });

  it("stock history: validates against corporate actions, stores unadjusted bars with lineage, then runs incrementally", async () => {
    const res = await ingestStockHistory({ db: h.db, bhavcopy, live }, ["HDFCBANK"], 2);
    expect(res.status).toBe("SUCCEEDED");
    const bars = await readDailyBars(h.db, "HDFCBANK", "2025-08-01", "2025-09-30");
    expect(bars.map((b) => b.close)).toEqual([1964.6, 1964.1, 973.4, 957.8]); // unadjusted as published
    expect(bars[0]!.provenance.ingestionRunId).toBe(res.runId);
    const codes = (await h.db.select().from(schema.dataQualityIssues)).map((i) => i.code);
    expect(codes).toContain("JUMP_EXPLAINED_BY_CA");
    expect(codes).not.toContain("UNEXPLAINED_JUMP");
    expect(await getWatermark(h.db, "daily_bars", "HDFCBANK")).toMatchObject({ earliestDate: "2024-12-04", latestDate: "2026-12-04" });

    const before = bhavcopy.calls.filter((c) => c === "get_stock_history").length;
    await ingestStockHistory({ db: h.db, bhavcopy, live }, ["HDFCBANK"], 2);
    expect(bhavcopy.calls.filter((c) => c === "get_stock_history").length).toBe(before); // nothing new to fetch
  });

  it("an unavailable corporate-action lookup does not block bars, is logged, and is retried next run", async () => {
    let caCalls = 0;
    const flaky = new Fake("nse-bhavcopy", {
      get_cache_status: () => fx.get_cache_status,
      get_stock_history: (a) => (a.symbol === "RELIANCE" ? fx.reliance_recent : { symbol: String(a.symbol), data: [] }),
      get_corporate_actions: () => (++caCalls === 1 ? { error: "NSE unavailable" } : fx.reliance_corporate_actions),
    });
    const deps = { db: h.db, bhavcopy: flaky, live };
    const first = await ingestStockHistory(deps, ["RELIANCE"], 1);
    expect(first).toMatchObject({ status: "SUCCEEDED", caUnavailable: 1 });
    expect(await readDailyBars(h.db, "RELIANCE", "2026-11-30", "2026-12-04")).toHaveLength(5);
    const codes = (await h.db.select().from(schema.dataQualityIssues)).map((i) => i.code);
    expect(codes).toContain("CA_UNAVAILABLE");
    // bars are current, but corporate actions are not: the next run fetches only the actions
    const historyCallsBefore = flaky.calls.filter((c) => c === "get_stock_history").length;
    const second = await ingestStockHistory(deps, ["RELIANCE"], 1);
    expect(second.corporateActions).toBe(7);
    expect(flaky.calls.filter((c) => c === "get_stock_history").length).toBe(historyCallsBefore);
  }, 30_000);

  it("a symbol the history server does not know is noted, not counted as a failure", async () => {
    const source = new Fake("nse-bhavcopy", {
      get_cache_status: () => fx.get_cache_status,
      get_corporate_actions: (a) => ({ symbol: String(a.symbol), actions: [] }),
      get_stock_history: (a) => (a.symbol === "NEWLIST" ? { error: "server error: Symbol not found: NEWLIST" } : { symbol: String(a.symbol), data: [] }),
    });
    const res = await ingestStockHistory({ db: h.db, bhavcopy: source, live }, ["NEWLIST", "OLDCO"], 1);
    expect(res).toMatchObject({ status: "SUCCEEDED", failures: 0, notInSource: 1, symbols: 1 });
    const codes = (await h.db.select().from(schema.dataQualityIssues)).filter((i) => i.key === "NEWLIST").map((i) => i.code);
    expect(codes).toEqual(["SYMBOL_NOT_IN_HISTORY_SOURCE"]);
    expect(await getWatermark(h.db, "daily_bars", "NEWLIST")).toBeNull(); // retried next run
  });

  it("a stock listed or renamed inside the window keeps the history the source has, and is not asked again", async () => {
    const lateco = { ...fx.reliance_recent, symbol: "LATECO", data: fx.reliance_recent.data.map((b) => ({ ...b, symbol: "LATECO" })) };
    const source = new Fake("nse-bhavcopy", {
      get_cache_status: () => fx.get_cache_status,
      get_corporate_actions: (a) => ({ symbol: String(a.symbol), actions: [] }),
      // as the server answers for any range before a symbol's first session
      get_stock_history: (a) => (a.endDate === "2026-12-04" ? lateco : { error: "Symbol not found: LATECO" }),
    });
    const deps = { db: h.db, bhavcopy: source, live };
    const first = await ingestStockHistory(deps, ["LATECO"], 1);
    expect(first).toMatchObject({ status: "SUCCEEDED", symbols: 1, bars: 5, failures: 0 });
    expect(first.notInSource ?? 0).toBe(0);
    expect(await getWatermark(h.db, "daily_bars", "LATECO")).toMatchObject({ earliestDate: "2025-12-04", latestDate: "2026-12-04" });
    const note = (await h.db.select().from(schema.dataQualityIssues)).find((i) => i.key === "LATECO" && i.code === "HISTORY_STARTS_LATER");
    expect(note).toMatchObject({ severity: "INFO", date: "2026-11-30" });

    // A longer window later: the extra range lies wholly before the listing, so it comes back empty.
    const wider = await ingestStockHistory(deps, ["LATECO"], 2);
    expect(wider).toMatchObject({ status: "SUCCEEDED", symbols: 1, failures: 0 });
    expect(wider.notInSource ?? 0).toBe(0);
    expect(await getWatermark(h.db, "daily_bars", "LATECO")).toMatchObject({ earliestDate: "2024-12-04", latestDate: "2026-12-04" });
    expect((await readDailyBars(h.db, "LATECO", "2021-12-06", "2026-12-04")).length).toBe(5);
  }, 30_000);

  it("a failing symbol makes the run PARTIAL and is logged, without stopping others", async () => {
    const broken = new Fake("nse-bhavcopy", { get_cache_status: () => fx.get_cache_status, get_corporate_actions: () => fx.reliance_corporate_actions, get_stock_history: () => ({ symbol: "X", data: "not-an-array" }) });
    const res = await ingestStockHistory({ db: h.db, bhavcopy: broken, live }, ["TCS", "INFY"], 1);
    expect(res.status).toBe("PARTIAL");
    expect(res.failures).toBe(2);
  });

  it("a split or bonus in a one-day append is looked up at once, even when corporate actions are recent", async () => {
    const run = async (symbol: string, caCheckMove?: number) => {
      let to = "2025-08-25";
      let caCalls = 0;
      const rows = fx.hdfcbank_bonus_window.data.map((b) => ({ ...b, symbol }));
      const source = new Fake("nse-bhavcopy", {
        get_cache_status: () => ({ ...fx.get_cache_status, cache_to: to }),
        get_stock_history: (a) => ({ ...fx.hdfcbank_bonus_window, symbol, next_end_date: null, data: rows.filter((b) => b.date <= String(a.endDate)) }),
        get_corporate_actions: () => {
          caCalls++;
          // the bonus only shows up in NSE's list once it is effective
          return { symbol, actions: to < "2025-08-26" ? [] : [{ exDate: "2025-08-26", actionType: "BONUS", purpose: "Bonus 1:1", adjustmentFactor: 0.5 }] };
        },
      });
      const deps = { db: h.db, bhavcopy: source, live };
      const opts = caCheckMove != null ? { caCheckMove } : {};
      await ingestStockHistory(deps, [symbol], 1, opts); // bars up to 2025-08-25, no actions yet
      to = "2025-08-26"; // next day: only the ex-date bar is new, and the action list is one day old
      const second = await ingestStockHistory(deps, [symbol], 1, opts);
      const issues = (await h.db.select().from(schema.dataQualityIssues)).filter((i) => i.key === `${symbol}:EQ` && i.date === "2025-08-26");
      return { second, caCalls, codes: issues.map((i) => i.code) };
    };
    const withCheck = await run("HDBX");
    expect(withCheck.second).toMatchObject({ status: "SUCCEEDED", bars: 1, caRefreshedOnMove: 1 });
    expect(withCheck.caCalls).toBe(2);
    expect(withCheck.codes).toContain("JUMP_EXPLAINED_BY_CA");
    expect(withCheck.codes).not.toContain("UNEXPLAINED_JUMP");
    expect(await readCorporateActions(h.db, "HDBX")).toHaveLength(1);
    // control: without the move check the recent (stale) list is trusted and the jump stays unexplained
    const withoutCheck = await run("HDBY", 10);
    expect(withoutCheck.caCalls).toBe(1);
    expect(withoutCheck.codes).toContain("UNEXPLAINED_JUMP");
  });

  it("stops cleanly at a time or storage budget, and the next run resumes", async () => {
    const deps = { db: h.db, bhavcopy, live };
    const timeUp = await ingestStockHistory({ ...deps, budget: { deadline: 0 } }, ["AAA1", "BBB1"], 1);
    expect(timeUp).toMatchObject({ status: "PARTIAL", stopReason: "TIME_BUDGET_REACHED", remaining: 2, symbols: 0 });
    const full = await ingestStockHistory({ ...deps, budget: { maxDbBytes: 1 } }, ["AAA1"], 1);
    expect(full).toMatchObject({ status: "PARTIAL", stopReason: "STORAGE_BUDGET_REACHED", remaining: 1 });
    const resumed = await ingestStockHistory({ ...deps, budget: { deadline: Date.now() + 60_000, maxDbBytes: 10 * 1024 ** 3 } }, ["AAA1", "BBB1"], 1);
    expect(resumed).toMatchObject({ status: "SUCCEEDED", symbols: 2 });
    expect(resumed).not.toHaveProperty("stopReason");
  });

  it("breadth: newest history first, the watermark grows only from its edges, and a failed oldest day is retried", async () => {
    let failOn: string | null = "2026-12-02";
    const asked: string[] = [];
    const source = new Fake("nse-bhavcopy", {
      get_market_breadth: (a) => {
        asked.push(String(a.date));
        return a.date === failOn ? { error: "no breadth for this date" } : { ...fx.breadth_2026_12_04, date: String(a.date) };
      },
    });
    const deps = { db: h.db, bhavcopy: source, live };
    expect(await ingestBreadth({ ...deps, budget: { deadline: 0 } }, "2026-12-01", "2026-12-04")).toMatchObject({ stopReason: "TIME_BUDGET_REACHED", remaining: 3 });
    const first = await ingestBreadth(deps, "2026-12-01", "2026-12-04");
    expect(first).toMatchObject({ status: "PARTIAL", days: 2, failures: 1 });
    expect(asked).toEqual(["2026-12-04", "2026-12-03", "2026-12-02"]);
    expect(await getWatermark(h.db, "market_breadth", "NSE")).toMatchObject({ earliestDate: "2026-12-03", latestDate: "2026-12-04" });
    failOn = null;
    asked.length = 0;
    expect(await ingestBreadth(deps, "2026-12-01", "2026-12-04")).toMatchObject({ status: "SUCCEEDED", days: 1 });
    expect(asked).toEqual(["2026-12-02"]);
    expect(await getWatermark(h.db, "market_breadth", "NSE")).toMatchObject({ earliestDate: "2026-12-02", latestDate: "2026-12-04" });
  });

  it("live snapshot registers instruments and stores exchange timestamps", async () => {
    const res = await ingestLiveSnapshot({ db: h.db, bhavcopy, live });
    // The stock without a price is registered, gets no quote, and is reported.
    expect(res).toMatchObject({ status: "SUCCEEDED", indices: 2, quotes: 1, instruments: 2, unpriced: 1 });
    const quotes = await h.db.select().from(schema.liveQuotes);
    expect(quotes.map((q) => q.symbol)).toEqual(["RELIANCE"]);
    expect(new Date(quotes[0]!.exchangeTs!).toISOString()).toBe("2026-12-04T10:30:28.000Z");
    const issues = await h.db.select().from(schema.dataQualityIssues).where(eq(schema.dataQualityIssues.code, "NO_TRADED_PRICE"));
    expect(issues.map((i) => i.message)).toEqual([expect.stringContaining("ZNOPRICE")]);
  });
});

describe("missingRanges", () => {
  it("covers backfill and append", () => {
    expect(missingRanges("2022-01-01", "2026-12-04", null, null)).toEqual([["2022-01-01", "2026-12-04"]]);
    expect(missingRanges("2022-01-01", "2026-12-04", "2024-01-01", "2026-12-01")).toEqual([
      ["2022-01-01", "2023-12-31"],
      ["2026-12-02", "2026-12-04"],
    ]);
    expect(missingRanges("2024-01-01", "2026-12-04", "2022-01-01", "2026-12-04")).toEqual([]);
  });
});
