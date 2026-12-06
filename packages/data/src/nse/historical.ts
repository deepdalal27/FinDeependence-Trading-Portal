import {
  addDays,
  addMonths,
  compareDates,
  type CorporateAction,
  type DailyBar,
  type IndexBar,
  type IsoDate,
  type MarketBreadth,
  type Provenance,
} from "@fd/core";
import { finiteOrNull, parseToolJson, positiveOrNull } from "../mcp/json.js";
import { ProviderResponseError, type ToolCaller } from "../mcp/types.js";
import { parseCorporateActionFactor } from "../quality/corporate-actions.js";
import type {
  RawIndexBar,
  RawStockBar} from "./raw.js";
import {
  RawBreadth,
  RawCacheStatus,
  RawCorporateActions,
  RawIndexHistory,
  RawIndexSnapshot,
  RawStockHistory,
} from "./raw.js";
import type { z } from "zod";

export interface FetchContext {
  ingestionRunId?: string | null;
  now?: () => Date;
  /** Retries for answers the server marks as temporary ("try again shortly"). Default 2. */
  transientRetries?: number;
  transientDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The history server does not know the symbol (seen for some recent listings and renamed symbols that the live
 * feed already lists). Not a data error: the symbol simply has no history here yet.
 */
export function isUnknownSymbolError(err: unknown): boolean {
  return err instanceof ProviderResponseError && /symbol not found|unknown symbol|no such symbol/i.test(err.message);
}

/**
 * "No data for index 'X' between A and B": the range is outside what the server holds. Its index history is much
 * shorter than its stock history (2 years against 5, found on the first full load in December 2026).
 */
export function isNoIndexDataError(err: unknown): boolean {
  return err instanceof ProviderResponseError && /no data for index/i.test(err.message);
}

/** The NSE servers answer some upstream outages with an error body that says to retry. */
export function isTransientProviderError(err: unknown): boolean {
  return err instanceof ProviderResponseError && /try again|could not be fetched|temporar|timed? ?out/i.test(err.message);
}

export interface CacheStatus {
  totalSymbols: number;
  totalDates: number;
  from: IsoDate;
  to: IsoDate;
  provenance: Provenance;
}

const STOCK_CHUNK_MONTHS = 3; // server maximum
const INDEX_CHUNK_MONTHS = 12; // server maximum

/**
 * Adapter for NSE's public "bhavcopy" MCP server (end-of-day history, ~5 years rolling).
 * All prices are UNADJUSTED exchange data. Fields the feed fills with 0 when it has no value
 * (deliveryQty, ch52WeekHigh/Low, index volume/turnover on some days) are normalised to null.
 */
export class NseHistoricalProvider {
  static readonly SOURCE = "NSE_BHAVCOPY_MCP" as const;

  constructor(
    private readonly caller: ToolCaller,
    private readonly ctx: FetchContext = {},
  ) {}

  private prov(tool: string, exchangeTimestamp: string | null = null): Provenance {
    return {
      source: NseHistoricalProvider.SOURCE,
      tool,
      retrievedAt: (this.ctx.now?.() ?? new Date()).toISOString(),
      exchangeTimestamp,
      ingestionRunId: this.ctx.ingestionRunId ?? null,
    };
  }

  async getCacheStatus(): Promise<CacheStatus> {
    const raw = parseToolJson("get_cache_status", await this.caller.callTool("get_cache_status", {}), RawCacheStatus);
    return {
      totalSymbols: raw.total_symbols,
      totalDates: raw.total_dates,
      from: raw.cache_from,
      to: raw.cache_to,
      provenance: this.prov("get_cache_status"),
    };
  }

  /**
   * Daily bars for [from, to], fetched newest-first in 3-month chunks chained through `next_end_date`.
   * An empty chunk (e.g. a suspension) does not end the walk; the walk ends once it passes `from`.
   *
   * The server answers "Symbol not found" for any range before a symbol's first session under its current name
   * (a listing or a rename inside the window), even when it holds later history. So after a chunk has been read,
   * that answer ends the walk with the history there is. On the first chunk it means the server does not know
   * the symbol, and it throws, unless the caller already holds bars for the symbol (`listed`): then the whole
   * range is before its history and the result is empty.
   */
  async getDailyBars(symbol: string, from: IsoDate, to: IsoDate, opts: { listed?: boolean } = {}): Promise<DailyBar[]> {
    const out = new Map<string, DailyBar>();
    let end: IsoDate = to;
    const maxChunks = Math.ceil(monthsBetween(from, to) / STOCK_CHUNK_MONTHS) + 2;
    for (let i = 0; i < maxChunks && compareDates(end, from) >= 0; i++) {
      let raw: z.infer<typeof RawStockHistory>;
      try {
        const res = await this.caller.callTool("get_stock_history", { symbol, months: STOCK_CHUNK_MONTHS, endDate: end });
        raw = parseToolJson("get_stock_history", res, RawStockHistory);
      } catch (err) {
        if (isUnknownSymbolError(err) && (i > 0 || opts.listed)) break; // walked back past the start of its history
        throw err;
      }
      const prov = this.prov("get_stock_history");
      for (const b of raw.data) {
        if (compareDates(b.date, from) < 0 || compareDates(b.date, to) > 0) continue;
        const bar = normaliseStockBar(b, prov);
        out.set(`${bar.series}|${bar.date}`, bar);
      }
      const next = raw.next_end_date ?? addDays(addMonths(end, -STOCK_CHUNK_MONTHS), -1);
      if (compareDates(next, end) >= 0) break; // defensive: server must move backwards
      end = next;
    }
    return [...out.values()].sort((a, b) => compareDates(a.date, b.date));
  }

  /**
   * Daily bars for one index in [from, to], newest chunk first. The walk stops where the server's index history
   * ends, so the result can start later than `from`; it is empty if the server has nothing in the range (an
   * unknown index name, or a range entirely before its history).
   */
  async getIndexBars(indexName: string, from: IsoDate, to: IsoDate): Promise<IndexBar[]> {
    const out = new Map<string, IndexBar>();
    let end: IsoDate = to;
    const maxChunks = Math.ceil(monthsBetween(from, to) / INDEX_CHUNK_MONTHS) + 2;
    for (let i = 0; i < maxChunks && compareDates(end, from) >= 0; i++) {
      let raw: z.infer<typeof RawIndexHistory>;
      try {
        raw = parseToolJson(
          "get_index_history",
          await this.caller.callTool("get_index_history", { indexName, months: INDEX_CHUNK_MONTHS, endDate: end }),
          RawIndexHistory,
        );
      } catch (err) {
        // walking back past the start of the server's index history: everything there is has been read
        if (isNoIndexDataError(err)) break;
        throw err;
      }
      const prov = this.prov("get_index_history");
      for (const b of raw.data) {
        if (compareDates(b.date, from) < 0 || compareDates(b.date, to) > 0) continue;
        out.set(b.date, normaliseIndexBar(b, prov));
      }
      const next = raw.next_end_date ?? addDays(addMonths(end, -INDEX_CHUNK_MONTHS), -1);
      if (compareDates(next, end) >= 0) break;
      end = next;
    }
    return [...out.values()].sort((a, b) => compareDates(a.date, b.date));
  }

  /** End-of-day values of all (or filtered) NSE indices for one session. Returns the actual session date used. */
  async getIndexSnapshot(date: IsoDate | "today", filter = ""): Promise<{ date: IsoDate; bars: IndexBar[] }> {
    const raw = parseToolJson(
      "get_index_snapshot",
      await this.caller.callTool("get_index_snapshot", { date, filter }),
      RawIndexSnapshot,
    );
    const prov = this.prov("get_index_snapshot");
    return {
      date: raw.date,
      bars: raw.indices.map((b) => normaliseIndexBar({ ...b, date: b.date ?? raw.date }, prov)),
    };
  }

  /**
   * Corporate actions with ex-date in [from, to]. A server-side `error` throws (never "no actions");
   * a `warning` is returned so callers can record that the list may be incomplete.
   */
  async getCorporateActions(
    symbol: string,
    from: IsoDate,
    to: IsoDate,
  ): Promise<{ actions: CorporateAction[]; warning: string | null }> {
    const raw = await this.withTransientRetry(async () =>
      parseToolJson(
        "get_corporate_actions",
        await this.caller.callTool("get_corporate_actions", { symbol, fromDate: from, toDate: to }),
        RawCorporateActions,
      ),
    );
    const prov = this.prov("get_corporate_actions");
    return {
      warning: raw.warning ?? null,
      actions: raw.actions.map((a) => normaliseCorporateAction(symbol, a, prov)),
    };
  }

  private async withTransientRetry<T>(fn: () => Promise<T>): Promise<T> {
    const retries = this.ctx.transientRetries ?? 2;
    const sleep = this.ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (attempt >= retries || !isTransientProviderError(err)) throw err;
        await sleep((this.ctx.transientDelayMs ?? 2_000) * (attempt + 1));
      }
    }
  }

  async getMarketBreadth(date: IsoDate): Promise<MarketBreadth> {
    const raw = parseToolJson(
      "get_market_breadth",
      await this.caller.callTool("get_market_breadth", { date }),
      RawBreadth,
    );
    return {
      date: raw.date,
      totalStocks: raw.total_stocks,
      advances: raw.advances,
      declines: raw.declines,
      unchanged: raw.unchanged,
      adRatio: finiteOrNull(raw.ad_ratio),
      totalVolume: positiveOrNull(raw.total_volume),
      provenance: this.prov("get_market_breadth"),
    };
  }
}

function monthsBetween(from: IsoDate, to: IsoDate): number {
  const [fy, fm] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  return Math.max(1, (ty - fy) * 12 + (tm - fm) + 1);
}

export function normaliseStockBar(b: z.infer<typeof RawStockBar>, provenance: Provenance): DailyBar {
  const volume = Math.max(0, Math.round(b.volume));
  const tradedValue = positiveOrNull(b.totalTradedValue);
  return {
    symbol: b.symbol.toUpperCase(),
    series: b.series,
    date: b.date,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    prevClose: positiveOrNull(b.prevClose),
    last: positiveOrNull(b.ltp),
    volume,
    tradedValue,
    vwap: tradedValue != null && volume > 0 ? tradedValue / volume : null,
    // The bhavcopy MCP publishes deliveryQty = 0 for every bar observed; 0 means "not published", not "no delivery".
    deliveryQty: positiveOrNull(b.deliveryQty) != null ? Math.round(b.deliveryQty!) : null,
    provenance,
  };
}

export function normaliseIndexBar(b: z.infer<typeof RawIndexBar>, provenance: Provenance): IndexBar {
  return {
    indexName: b.indexName,
    date: b.date,
    open: positiveOrNull(b.open),
    high: positiveOrNull(b.high),
    low: positiveOrNull(b.low),
    close: b.close,
    volume: positiveOrNull(b.volume),
    turnoverCr: positiveOrNull(b.turnoverCr),
    pe: positiveOrNull(b.pe),
    pb: positiveOrNull(b.pb),
    divYield: finiteOrNull(b.divYield),
    provenance,
  };
}

const ACTION_TYPES = new Set(["SPLIT", "BONUS", "DIVIDEND", "RIGHTS", "DEMERGER", "OTHER"]);

export function normaliseCorporateAction(
  symbol: string,
  a: { exDate: string; actionType: string; purpose: string; adjustmentFactor: number },
  provenance: Provenance,
): CorporateAction {
  let actionType = a.actionType.toUpperCase();
  if (actionType === "OTHER") {
    if (/demerger/i.test(a.purpose)) actionType = "DEMERGER";
    else if (/rights/i.test(a.purpose)) actionType = "RIGHTS";
  }
  if (!ACTION_TYPES.has(actionType)) actionType = "OTHER";
  // Prefer the server's factor; fall back to parsing the purpose text only when the server gives none.
  const factor =
    Number.isFinite(a.adjustmentFactor) && a.adjustmentFactor > 0
      ? a.adjustmentFactor
      : (parseCorporateActionFactor(a.purpose) ?? 1);
  return {
    symbol: symbol.toUpperCase(),
    exDate: a.exDate,
    actionType: actionType as CorporateAction["actionType"],
    purpose: a.purpose,
    adjustmentFactor: factor,
    provenance,
  };
}
