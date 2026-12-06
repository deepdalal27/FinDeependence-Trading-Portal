import { describe, expect, it } from "vitest";
import fx from "../__fixtures__/nse-bhavcopy.json" with { type: "json" };
import { FakeToolCaller } from "../__fixtures__/fake-caller.js";
import { ProviderResponseError } from "../mcp/types.js";
import { NseHistoricalProvider } from "./historical.js";

const now = () => new Date("2026-12-06T11:00:00Z");

describe("NseHistoricalProvider.getDailyBars", () => {
  it("normalises bhavcopy rows: 0 placeholders become null, VWAP is derived, provenance is attached", async () => {
    const caller = new FakeToolCaller("nse-bhavcopy", {
      get_stock_history: (a) => (a.endDate === "2026-12-04" ? fx.reliance_recent : { symbol: "RELIANCE", data: [], next_end_date: "2026-08-28" }),
    });
    const p = new NseHistoricalProvider(caller, { now, ingestionRunId: "run-1" });
    const bars = await p.getDailyBars("RELIANCE", "2026-11-30", "2026-12-04");
    expect(bars).toHaveLength(5);
    const last = bars.at(-1)!;
    expect(last.date).toBe("2026-12-04");
    expect(last.close).toBe(1341.6);
    expect(last.deliveryQty).toBeNull(); // feed publishes 0 => not available
    expect(last.vwap).toBeCloseTo(2.22274305647e10 / 16641669, 6);
    expect(last.vwap!).toBeGreaterThan(last.low);
    expect(last.vwap!).toBeLessThan(last.high);
    expect(last.provenance).toMatchObject({ source: "NSE_BHAVCOPY_MCP", tool: "get_stock_history", ingestionRunId: "run-1" });
    expect(caller.calls[0]!.args).toEqual({ symbol: "RELIANCE", months: 3, endDate: "2026-12-04" });
  });

  it("chains chunks through next_end_date and keeps walking past an empty chunk", async () => {
    const caller = new FakeToolCaller("nse-bhavcopy", {
      get_stock_history: (a) => {
        if (a.endDate === "2025-11-30") return { symbol: "X", data: [], next_end_date: "2025-08-29" };
        if (a.endDate === "2025-08-29") return fx.hdfcbank_bonus_window;
        return { symbol: "X", data: [], next_end_date: "2025-05-21" };
      },
    });
    const p = new NseHistoricalProvider(caller, { now });
    const bars = await p.getDailyBars("HDFCBANK", "2025-08-01", "2025-11-30");
    expect(bars.map((b) => b.date)).toEqual(["2025-08-22", "2025-08-25", "2025-08-26", "2025-08-28"]);
    expect(caller.calls.map((c) => c.args.endDate)).toEqual(["2025-11-30", "2025-08-29"]);
  });

  it("ends the walk where a listing or rename inside the window starts the symbol's history", async () => {
    // The server answers "Symbol not found" for ranges before a symbol's first session: seen for ADANIENSOL
    // (renamed in 2023) and AGARWALEYE (listed February 2025), which both have later history.
    const caller = new FakeToolCaller("nse-bhavcopy", {
      get_stock_history: (a) => (a.endDate === "2026-12-04" ? fx.reliance_recent : { error: "Symbol not found: RELIANCE", hint: "Use search_symbols tool to find valid symbols" }),
    });
    const bars = await new NseHistoricalProvider(caller, { now }).getDailyBars("RELIANCE", "2021-12-06", "2026-12-04");
    expect(bars.map((b) => b.date)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(caller.calls).toHaveLength(2);
  });

  it("a range wholly before a known symbol's history is empty; for an unknown symbol it throws", async () => {
    const caller = new FakeToolCaller("nse-bhavcopy", { get_stock_history: () => ({ error: "Symbol not found: NEWCO" }) });
    const p = new NseHistoricalProvider(caller, { now });
    await expect(p.getDailyBars("NEWCO", "2021-12-06", "2024-12-05", { listed: true })).resolves.toEqual([]);
    await expect(p.getDailyBars("NEWCO", "2021-12-06", "2024-12-05")).rejects.toBeInstanceOf(ProviderResponseError);
  });

  it("other errors on an older chunk still throw", async () => {
    const caller = new FakeToolCaller("nse-bhavcopy", {
      get_stock_history: (a) => (a.endDate === "2026-12-04" ? fx.reliance_recent : { error: "upstream timeout" }),
    });
    await expect(new NseHistoricalProvider(caller, { now }).getDailyBars("RELIANCE", "2026-01-01", "2026-12-04")).rejects.toThrow(/timeout/);
  });

  it("throws on a server error body instead of returning an empty series", async () => {
    const caller = new FakeToolCaller("nse-bhavcopy", { get_stock_history: () => ({ error: "Symbol not found" }) });
    await expect(new NseHistoricalProvider(caller).getDailyBars("NOPE", "2026-01-01", "2026-02-01")).rejects.toBeInstanceOf(
      ProviderResponseError,
    );
  });
});

describe("corporate actions: transient upstream errors", () => {
  // Observed during the audit: HDFCBANK's lookup first answered with this body, then succeeded on retry.
  const transient = { error: "Corporate actions for HDFCBANK could not be fetched from NSE right now. This does NOT mean there are none — try again shortly." };
  const ok = { symbol: "HDFCBANK", actions: [{ exDate: "2025-08-26", actionType: "BONUS", purpose: "Bonus 1:1", adjustmentFactor: 0.5 }] };

  it("retries a 'try again' error and then returns the actions", async () => {
    let n = 0;
    const caller = new FakeToolCaller("nse-bhavcopy", { get_corporate_actions: () => (++n === 1 ? transient : ok) });
    const p = new NseHistoricalProvider(caller, { sleep: async () => undefined });
    const { actions } = await p.getCorporateActions("HDFCBANK", "2025-08-01", "2025-09-30");
    expect(actions).toHaveLength(1);
    expect(n).toBe(2);
  });

  it("gives up after the retry budget and never reports 'no actions'", async () => {
    const caller = new FakeToolCaller("nse-bhavcopy", { get_corporate_actions: () => transient });
    const p = new NseHistoricalProvider(caller, { sleep: async () => undefined, transientRetries: 1 });
    await expect(p.getCorporateActions("HDFCBANK", "2025-08-01", "2025-09-30")).rejects.toThrow(/could not be fetched/);
    expect(caller.calls).toHaveLength(2);
  });
});

describe("NseHistoricalProvider other tools", () => {
  const caller = new FakeToolCaller("nse-bhavcopy", {
    get_index_history: () => fx.nifty_recent,
    get_corporate_actions: () => fx.reliance_corporate_actions,
    get_market_breadth: () => fx.breadth_2026_12_04,
    get_cache_status: () => fx.get_cache_status,
  });
  const p = new NseHistoricalProvider(caller, { now });

  it("index bars: zero volume/turnover is 'not published'", async () => {
    const bars = await p.getIndexBars("Nifty 50", "2026-12-02", "2026-12-04");
    expect(bars).toHaveLength(3);
    expect(bars[1]!.volume).toBeNull();
    expect(bars[1]!.turnoverCr).toBeNull();
    expect(bars[2]!.volume).toBe(296632748);
    expect(bars[2]!.pe).toBe(20.93);
  });

  it("index bars: stop where the server's index history ends (2 years), and still fail on other errors", async () => {
    // the server's own answer for a chunk before its index history (probed 2026-12-06)
    const noData = (a: Record<string, unknown>) => ({
      error: `No data for index '${String(a.indexName)}' between 2022-12-01 and 2023-12-01`,
      similar_indices: ["NIFTY 50", "NIFTY 500"],
      hint: "Use get_index_snapshot to list all available index names",
    });
    const walk = new FakeToolCaller("nse-bhavcopy", {
      get_index_history: (a) => (String(a.endDate) >= "2026-01-01" ? fx.nifty_recent : noData(a)),
    });
    const bars = await new NseHistoricalProvider(walk, { now }).getIndexBars("Nifty 50", "2021-12-06", "2026-12-04");
    expect(bars.map((b) => b.date)).toEqual(["2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(walk.calls.map((c) => c.args.endDate)).toEqual(["2026-12-04", "2025-12-01"]);

    const none = new FakeToolCaller("nse-bhavcopy", { get_index_history: noData });
    expect(await new NseHistoricalProvider(none, { now }).getIndexBars("Nifty Typo", "2021-12-06", "2026-12-04")).toEqual([]);

    const down = new FakeToolCaller("nse-bhavcopy", { get_index_history: () => ({ error: "Internal error" }) });
    await expect(new NseHistoricalProvider(down, { now }).getIndexBars("Nifty 50", "2025-12-06", "2026-12-04")).rejects.toThrow(ProviderResponseError);
  });

  it("corporate actions: maps demergers and keeps the server factor", async () => {
    const { actions, warning } = await p.getCorporateActions("RELIANCE", "2021-12-01", "2026-12-06");
    expect(warning).toBeNull();
    expect(actions.find((a) => a.exDate === "2024-10-28")).toMatchObject({ actionType: "BONUS", adjustmentFactor: 0.5 });
    expect(actions.find((a) => a.exDate === "2023-07-20")?.actionType).toBe("DEMERGER");
  });

  it("breadth and cache status", async () => {
    const b = await p.getMarketBreadth("2026-12-04");
    expect(b).toMatchObject({ advances: 1606, declines: 2007, adRatio: 0.8 });
    const s = await p.getCacheStatus();
    expect(s).toMatchObject({ from: "2021-12-06", to: "2026-12-04", totalSymbols: 7117 });
  });
});
