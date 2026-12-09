import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveIndex } from "@/lib/live";
import { getLiveSnapshot } from "./live";

/**
 * The live reader against a stand-in for NSE's feed: what reaches the browser, a stock the feed does not price, and
 * a feed that cannot be reached (asked again only after a pause, not on every request).
 */
const feed = vi.hoisted(() => ({
  quotes: new Map<string, unknown>(),
  down: false,
  calls: 0,
  indexCalls: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@fd/data/live", () => {
  class McpToolError extends Error {}
  class NseLiveProvider {
    async getStockQuote(symbol: string) {
      feed.calls++;
      if (feed.down) throw new McpToolError("connect failed");
      const q = feed.quotes.get(symbol);
      if (!q) throw new Error(`[cm_get_stock_quote] tool error: Symbol '${symbol}' not found`);
      return q;
    }
    async getLiveIndices() {
      feed.indexCalls++;
      if (feed.down) throw new McpToolError("connect failed");
      return {
        warning: null,
        values: [
          { indexName: "NIFTY 50", group: "derivatives", last: 25934.5, previousClose: 25935.35, change: -0.85, pctChange: 0, open: null, high: null, low: null, provenance: { exchangeTimestamp: "2026-12-09T06:58:00.000Z" } },
          { indexName: "INDIA VIX", group: "broad", last: 14.45, previousClose: 14.43, change: 0.02, pctChange: 0.13, open: null, high: null, low: null, provenance: { exchangeTimestamp: "2026-12-09T06:58:00.000Z" } },
        ],
      };
    }
  }
  return { NseLiveProvider, McpToolError, McpHttpToolCaller: class {}, RateLimiter: class {}, DEFAULT_NSE_LIVE_MCP_URL: "https://feed.invalid/mcp" };
});

const quote = (symbol: string, last: number) => ({
  symbol, series: "EQ", last, open: 1322.1, high: 1326.4, low: 1307.1, prevClose: 1327.1, change: last - 1327.1, pctChange: -1.31,
  volume: 6_780_192, valueCr: 891.98, high52w: 1611.8, low52w: 1152.2, pctChange30d: -1.11,
  provenance: { source: "NSE_LIVE_MCP", tool: "cm_get_stock_quote", retrievedAt: "2026-12-09T06:58:30.000Z", exchangeTimestamp: "2026-12-09T06:58:26.000Z", ingestionRunId: null },
});

// the reader keeps values about a minute: each test starts ten minutes after the last
let clock = Date.parse("2026-12-09T07:00:00Z");
vi.useFakeTimers({ toFake: ["Date"] });
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  clock += 10 * 60_000;
  vi.setSystemTime(clock);
  feed.quotes.clear();
  feed.down = false;
  feed.calls = 0;
  feed.indexCalls = 0;
});

describe("getLiveSnapshot", () => {
  it("returns the feed's prices and index values under the board's names", async () => {
    feed.quotes.set("RELIANCE", quote("RELIANCE", 1310.3));
    const snap = await getLiveSnapshot({ symbols: ["RELIANCE", "NOSUCH"], indices: ["Nifty 50", "India VIX", "Nifty Bank"] }, () => new Date("2026-12-09T07:00:00Z"));
    expect(snap.error).toBeNull();
    expect(snap.retrievedAt).toBe("2026-12-09T07:00:00.000Z");
    expect(snap.quotes.RELIANCE).toEqual({
      symbol: "RELIANCE", last: 1310.3, change: 1310.3 - 1327.1, pctChange: -1.31, prevClose: 1327.1, open: 1322.1, high: 1326.4, low: 1307.1,
      volume: 6_780_192, at: "2026-12-09T06:58:26.000Z",
    });
    expect(snap.unpriced).toEqual(["NOSUCH"]);
    // Nifty Bank is not in the stand-in's list: left out, never invented
    expect(snap.indices.map((i: LiveIndex) => [i.name, i.last])).toEqual([["Nifty 50", 25934.5], ["India VIX", 14.45]]);
  });

  it("asks the feed for each stock about once a minute however often pages ask", async () => {
    feed.quotes.set("TCS", quote("TCS", 3000));
    await Promise.all([getLiveSnapshot({ symbols: ["TCS"], indices: [] }), getLiveSnapshot({ symbols: ["TCS"], indices: [] })]);
    await getLiveSnapshot({ symbols: ["TCS"], indices: ["Nifty 50"] });
    await getLiveSnapshot({ symbols: [], indices: ["India VIX"] });
    expect(feed.calls).toBe(1);
    expect(feed.indexCalls).toBe(1);
  });

  it("says so when the feed cannot be reached, and does not ask it again on every request", async () => {
    feed.down = true;
    const snap = await getLiveSnapshot({ symbols: ["TCS"], indices: ["Nifty 50"] });
    expect(snap.error).toMatch(/could not be reached/);
    expect(snap.quotes).toEqual({});
    expect(snap.unpriced).toEqual([]);
    expect(snap.indices).toEqual([]);
    await getLiveSnapshot({ symbols: ["TCS"], indices: ["Nifty 50"] });
    expect(feed.calls).toBe(1);
    expect(feed.indexCalls).toBe(1);
  });
});
