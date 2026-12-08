import { parseNseTimestamp, type LiveIndexValue, type LiveQuote, type Provenance } from "@fd/core";
import { finiteOrNull, parseToolJson, positiveOrNull } from "../mcp/json.js";
import type { ToolCaller } from "../mcp/types.js";
import type { FetchContext } from "./historical.js";
import type { RawLiveStock} from "./raw.js";
import { RawAllStocksStatus, RawLiveEquityList, RawLiveIndices, RawLiveStockQuote } from "./raw.js";
import type { z } from "zod";

export type LiveIndexGroup = "derivatives" | "broad" | "sectoral" | "strategy" | "thematic" | "fixed_income";

/** A stock the feed listed without a traded price: it is registered, but no price is reported and none is invented. */
export interface UnpricedStock {
  symbol: string;
  series: string | null;
  provenance: Provenance;
}

export interface EquityPage {
  quotes: LiveQuote[];
  unpriced: UnpricedStock[];
  /** Rows returned, priced or not: a full page means the prefix holds more. */
  rows: number;
}

export interface FeedStatus {
  available: boolean;
  lastCrawled: string | null;
  crawlIntervalMinutes: number | null;
  segmentCounts: Record<string, number>;
}

/**
 * Adapter for NSE's public "cm-market" MCP server: a DELAYED (1–3 min) snapshot of the current session.
 * It is not tick data and has no intraday candle history. Outside 09:15–15:30 IST it returns the last
 * published values; consumers must show the exchange timestamp and a freshness label.
 */
export class NseLiveProvider {
  static readonly SOURCE = "NSE_LIVE_MCP" as const;

  constructor(
    private readonly caller: ToolCaller,
    private readonly ctx: FetchContext = {},
  ) {}

  private prov(tool: string, exchangeTs: string | null | undefined): Provenance {
    return {
      source: NseLiveProvider.SOURCE,
      tool,
      retrievedAt: (this.ctx.now?.() ?? new Date()).toISOString(),
      exchangeTimestamp: parseNseTimestamp(exchangeTs ?? null)?.toISOString() ?? null,
      ingestionRunId: this.ctx.ingestionRunId ?? null,
    };
  }

  async getStockQuote(symbol: string): Promise<LiveQuote> {
    const raw = parseToolJson(
      "cm_get_stock_quote",
      await this.caller.callTool("cm_get_stock_quote", { symbol }),
      RawLiveStockQuote,
    );
    const q = normaliseLiveStock(raw.stock, this.prov("cm_get_stock_quote", raw.stock.latestTimestamp));
    if (!q) throw new Error(`[cm_get_stock_quote] no traded price for ${symbol}`);
    return q;
  }

  /** One page of the mainboard equity snapshot; `prefix` filters by symbol prefix. Max 500 rows per call (server limit). */
  async getEquityPage(prefix = "", limit = 500): Promise<EquityPage> {
    const raw = parseToolJson(
      "cm_get_equity_stocks",
      await this.caller.callTool("cm_get_equity_stocks", { symbolFilter: prefix, limit }),
      RawLiveEquityList,
    );
    const page: EquityPage = { quotes: [], unpriced: [], rows: raw.stocks.length };
    for (const s of raw.stocks) {
      const provenance = this.prov("cm_get_equity_stocks", s.latestTimestamp);
      const q = normaliseLiveStock(s, provenance);
      if (q) page.quotes.push(q);
      else page.unpriced.push({ symbol: s.symbol.toUpperCase(), series: s.series ?? null, provenance });
    }
    return page;
  }

  /** Mainboard equity snapshot, rows with a traded price only. */
  async getEquityStocks(prefix = "", limit = 500): Promise<LiveQuote[]> {
    return (await this.getEquityPage(prefix, limit)).quotes;
  }

  /**
   * Enumerates the full mainboard equity universe by walking symbol prefixes, splitting a prefix
   * whenever a page comes back full (the server caps pages at 500 rows).
   */
  async listEquityUniverse(): Promise<{ quotes: LiveQuote[]; unpriced: UnpricedStock[] }> {
    const LIMIT = 500;
    // NSE symbols also contain "&" and "-" (e.g. M&M, BAJAJ-AUTO)
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789&-".split("");
    const seen = new Map<string, LiveQuote>();
    const unpriced = new Map<string, UnpricedStock>();
    const keep = (page: EquityPage, only?: string) => {
      for (const q of page.quotes) if (only == null || q.symbol === only) seen.set(q.symbol, q);
      for (const u of page.unpriced) if (only == null || u.symbol === only) unpriced.set(u.symbol, u);
    };
    const walk = async (prefix: string): Promise<void> => {
      const page = await this.getEquityPage(prefix, LIMIT);
      if (page.rows >= LIMIT && prefix.length < 4) {
        for (const ch of alphabet) await walk(prefix + ch);
        // symbols equal to the prefix itself (e.g. "SBI" under "SBI") are caught by the exact-match pass below
        keep(page, prefix);
        return;
      }
      keep(page);
    };
    for (const ch of alphabet.filter((c) => /[A-Z0-9]/.test(c))) await walk(ch);
    for (const symbol of seen.keys()) unpriced.delete(symbol); // priced on another page
    const bySymbol = <T extends { symbol: string }>(a: T, b: T) => a.symbol.localeCompare(b.symbol);
    return { quotes: [...seen.values()].sort(bySymbol), unpriced: [...unpriced.values()].sort(bySymbol) };
  }

  async getLiveIndices(group: LiveIndexGroup | "" = "", nameFilter = ""): Promise<{
    values: LiveIndexValue[];
    warning: string | null;
  }> {
    const raw = parseToolJson(
      "cm_get_live_indices",
      await this.caller.callTool("cm_get_live_indices", { group, nameFilter }),
      RawLiveIndices,
    );
    const values: LiveIndexValue[] = [];
    for (const [g, list] of Object.entries(raw.indices)) {
      for (const i of list) {
        values.push({
          indexName: i.indexName,
          group: g,
          last: i.last,
          previousClose: positiveOrNull(i.previousClose),
          change: finiteOrNull(i.change),
          pctChange: finiteOrNull(i.percChange),
          // open/high/low are omitted before the open; never report them as 0
          open: positiveOrNull(i.open),
          high: positiveOrNull(i.high),
          low: positiveOrNull(i.low),
          provenance: this.prov("cm_get_live_indices", i.timeVal ?? raw.nseTimestamp),
        });
      }
    }
    return { values, warning: raw.warning ?? null };
  }

  async getAllStocksStatus(): Promise<FeedStatus> {
    const raw = parseToolJson(
      "cm_get_allstocks_status",
      await this.caller.callTool("cm_get_allstocks_status", {}),
      RawAllStocksStatus,
    );
    return {
      available: raw.available,
      lastCrawled: raw.lastCrawled ?? null,
      crawlIntervalMinutes: raw.crawlIntervalMinutes ?? null,
      segmentCounts: raw.segmentCounts ?? {},
    };
  }
}

/** A row of the feed as a quote, or null when it has no traded price (a missing price is never reported as one). */
export function normaliseLiveStock(s: z.infer<typeof RawLiveStock>, provenance: Provenance): LiveQuote | null {
  const last = positiveOrNull(s.lastTradedPrice);
  if (last == null) return null;
  return {
    symbol: s.symbol.toUpperCase(),
    series: s.series ?? null,
    last,
    open: positiveOrNull(s.openPrice),
    high: positiveOrNull(s.highPrice),
    low: positiveOrNull(s.lowPrice),
    prevClose: positiveOrNull(s.preClosePrice),
    change: finiteOrNull(s.change),
    pctChange: finiteOrNull(s.perChange),
    volume: finiteOrNull(s.volume),
    valueCr: finiteOrNull(s.value),
    high52w: positiveOrNull(s.fiftyTwoWeekHigh),
    low52w: positiveOrNull(s.fiftyTwoWeekLow),
    pctChange30d: finiteOrNull(s.perChange30d),
    provenance,
  };
}
