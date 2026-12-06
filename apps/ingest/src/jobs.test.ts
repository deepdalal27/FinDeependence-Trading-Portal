import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countRows, getWatermark, openDb, readDailyBars, schema, type DbHandle } from "@fd/db";
import type { ToolCaller } from "@fd/data";
import fx from "../../../packages/data/src/__fixtures__/nse-bhavcopy.json" with { type: "json" };
import liveFx from "../../../packages/data/src/__fixtures__/nse-live.json" with { type: "json" };
import { ingestIndices, ingestLiveSnapshot, ingestStockHistory, missingRanges } from "./jobs.js";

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
  cm_get_equity_stocks: (a) => ({ updatedAt: "2026-12-06T11:00:00Z", stocks: String(a.symbolFilter) === "R" ? [liveFx.reliance_quote.stock] : [] }),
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

  it("a failing symbol makes the run PARTIAL and is logged, without stopping others", async () => {
    const broken = new Fake("nse-bhavcopy", { get_cache_status: () => fx.get_cache_status, get_corporate_actions: () => fx.reliance_corporate_actions, get_stock_history: () => ({ symbol: "X", data: "not-an-array" }) });
    const res = await ingestStockHistory({ db: h.db, bhavcopy: broken, live }, ["TCS", "INFY"], 1);
    expect(res.status).toBe("PARTIAL");
    expect(res.failures).toBe(2);
  });

  it("live snapshot registers instruments and stores exchange timestamps", async () => {
    const res = await ingestLiveSnapshot({ db: h.db, bhavcopy, live });
    expect(res).toMatchObject({ status: "SUCCEEDED", indices: 2, quotes: 1, instruments: 1 });
    const [q] = await h.db.select().from(schema.liveQuotes);
    expect(new Date(q!.exchangeTs!).toISOString()).toBe("2026-12-04T10:30:28.000Z");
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
