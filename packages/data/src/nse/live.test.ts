import { describe, expect, it } from "vitest";
import fx from "../__fixtures__/nse-live.json" with { type: "json" };
import { FakeToolCaller } from "../__fixtures__/fake-caller.js";
import { NseLiveProvider } from "./live.js";

describe("NseLiveProvider", () => {
  it("parses a quote with the exchange timestamp in IST → UTC and treats 0 indicative close as absent", async () => {
    const caller = new FakeToolCaller("nse-live", { cm_get_stock_quote: () => fx.reliance_quote });
    const q = await new NseLiveProvider(caller).getStockQuote("RELIANCE");
    expect(q.last).toBe(1341.6);
    expect(q.valueCr).toBeCloseTo(2222.73, 2);
    expect(q.high52w).toBe(1611.8);
    expect(q.provenance.exchangeTimestamp).toBe("2026-12-04T10:30:28.000Z");
    expect(q.provenance.source).toBe("NSE_LIVE_MCP");
  });

  it("parses grouped live indices with per-row timestamps", async () => {
    const caller = new FakeToolCaller("nse-live", { cm_get_live_indices: () => fx.derivatives_indices });
    const { values } = await new NseLiveProvider(caller).getLiveIndices("derivatives");
    expect(values.map((v) => v.indexName)).toEqual(["NIFTY 50", "NIFTY BANK"]);
    expect(values[1]).toMatchObject({ group: "derivatives", last: 64118.75, pctChange: 1.33 });
    expect(values[0]!.provenance.exchangeTimestamp).toBe("2026-12-04T10:10:00.000Z");
  });

  it("enumerates the universe by splitting full prefix pages, listing stocks without a traded price apart", async () => {
    const symbols = ["SBIN", "SBICARD", "SAIL", "M&M", "MARUTI", "TCS"];
    // The feed sends a null price for some listed rows (seen 8 Dec 2026); SAIL here.
    const stock = (s: string) => ({ symbol: s, series: "EQ", lastTradedPrice: s === "SAIL" ? null : 100 });
    const caller = new FakeToolCaller("nse-live", {
      cm_get_equity_stocks: (a) => {
        const prefix = String(a.symbolFilter);
        const limit = Number(a.limit);
        const matches = symbols.filter((s) => s.startsWith(prefix));
        // simulate a full page for "S" and "M" so the walker must split them; an unpriced row still fills a page
        const full = prefix === "S" || prefix === "M";
        const page = full ? Array.from({ length: limit }, (_, i) => stock(i === 0 && prefix === "S" ? "SAIL" : matches[0]!)) : matches.map(stock);
        return { updatedAt: "2026-12-06T11:00:00Z", stocks: page };
      },
    });
    const { quotes, unpriced } = await new NseLiveProvider(caller).listEquityUniverse();
    expect(quotes.map((q) => q.symbol).sort()).toEqual(symbols.filter((s) => s !== "SAIL").sort());
    expect(unpriced.map((u) => u.symbol)).toEqual(["SAIL"]);
    expect(quotes.every((q) => q.last === 100)).toBe(true);
  });
});
