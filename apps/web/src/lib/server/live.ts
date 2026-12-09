import "server-only";
import type { LiveIndexValue, LiveQuote } from "@fd/core";
import { DEFAULT_NSE_LIVE_MCP_URL, McpHttpToolCaller, McpToolError, NseLiveProvider, RateLimiter } from "@fd/data/live";
import { LIVE_INDEX_NAMES, type LiveIndex, type LivePrice, type LiveQuery, type LiveSnapshot } from "@/lib/live";
import { TtlCache } from "@/lib/ttl-cache";

/**
 * Reads NSE's official cm-market feed (an MCP server, public, no key) at view time, for /api/live. The feed refreshes
 * once a minute, so each stock and the index list are read at most about once a minute per server instance however
 * often pages ask; when the feed is down it is asked again after 20 seconds, not on every request. Nothing is stored
 * in the database.
 */

const FEED_DOWN = "NSE's live feed could not be reached just now, so the pages show the last close.";

type QuoteResult = { kind: "price"; price: LivePrice } | { kind: "unpriced" } | { kind: "down" };
type IndexResult = { kind: "values"; values: LiveIndexValue[] } | { kind: "down" };

const quotes = new TtlCache<QuoteResult>({ ttlMs: 50_000, failTtlMs: 20_000, maxEntries: 3_000 });
const indexList = new TtlCache<IndexResult>({ ttlMs: 50_000, failTtlMs: 20_000, maxEntries: 1 });

let provider: NseLiveProvider | null = null;

function feed(): NseLiveProvider {
  provider ??= new NseLiveProvider(
    new McpHttpToolCaller({
      serverId: "nse-live",
      url: process.env.NSE_LIVE_MCP_URL || DEFAULT_NSE_LIVE_MCP_URL,
      clientName: "findeependence-portal-web",
      // a page waits for this: fail fast, and retry once (a server can drop an idle session)
      timeoutMs: 6_000,
      retries: 1,
      // polite to a free public service: at most 5 calls a second, 3 at once, per server instance
      limiter: new RateLimiter(5, 3),
    }),
  );
  return provider;
}

const toPrice = (q: LiveQuote): LivePrice => ({
  symbol: q.symbol,
  last: q.last,
  change: q.change,
  pctChange: q.pctChange,
  prevClose: q.prevClose,
  open: q.open,
  high: q.high,
  low: q.low,
  volume: q.volume,
  at: q.provenance.exchangeTimestamp,
});

async function loadQuote(symbol: string): Promise<QuoteResult> {
  try {
    return { kind: "price", price: toPrice(await feed().getStockQuote(symbol)) };
  } catch (err) {
    // a transport failure means the feed is down; any other answer (unknown symbol, no traded price) is about the stock
    if (err instanceof McpToolError) {
      console.warn("[live] quote failed:", err.message.replace(/\{.*$/s, ""));
      return { kind: "down" };
    }
    return { kind: "unpriced" };
  }
}

async function loadIndices(): Promise<IndexResult> {
  try {
    return { kind: "values", values: (await feed().getLiveIndices("", "")).values };
  } catch (err) {
    console.warn("[live] indices failed:", (err as Error).message.slice(0, 200));
    return { kind: "down" };
  }
}

/** The live values a page asked for. Never throws: a feed that is down gives an empty snapshot with `error` set. */
export async function getLiveSnapshot(query: LiveQuery, now: () => Date = () => new Date()): Promise<LiveSnapshot> {
  const [quoteResults, indexResult] = await Promise.all([
    Promise.all(query.symbols.map((s) => quotes.get(s, () => loadQuote(s), (r) => r.kind === "down"))),
    query.indices.length ? indexList.get("all", loadIndices, (r) => r.kind === "down") : Promise.resolve(null),
  ]);

  const snapshot: LiveSnapshot = { retrievedAt: now().toISOString(), quotes: {}, unpriced: [], indices: [], error: null };
  let down = false;
  query.symbols.forEach((symbol, i) => {
    const r = quoteResults[i]!;
    if (r.kind === "price") snapshot.quotes[symbol] = r.price;
    else if (r.kind === "unpriced") snapshot.unpriced.push(symbol);
    else down = true;
  });
  if (indexResult?.kind === "down") down = true;
  else if (indexResult) {
    const byName = new Map(indexResult.values.map((v) => [v.indexName.toUpperCase(), v]));
    for (const name of query.indices) {
      const v = byName.get(LIVE_INDEX_NAMES[name]!.toUpperCase());
      if (v) snapshot.indices.push(toIndex(name, v));
    }
  }
  if (down) snapshot.error = FEED_DOWN;
  return snapshot;
}

const toIndex = (name: string, v: LiveIndexValue): LiveIndex => ({
  name,
  last: v.last,
  change: v.change,
  pctChange: v.pctChange,
  prevClose: v.previousClose,
  at: v.provenance.exchangeTimestamp,
});
