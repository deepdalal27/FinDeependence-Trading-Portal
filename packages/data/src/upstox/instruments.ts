/**
 * Upstox's instrument list (public, no token): which ISIN and instrument key each NSE symbol has. The fundamentals
 * API is addressed by ISIN. The file is a gzip-compressed JSON array of every NSE instrument (equities, indices and
 * derivatives); only cash-market equities are kept.
 */
import { gunzipSync } from "node:zlib";
import type { FetchFn } from "../stockscans/oauth.js";

export const DEFAULT_UPSTOX_NSE_INSTRUMENTS_URL = "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz";

export interface UpstoxEquity {
  symbol: string;
  isin: string;
  /** For example NSE_EQ|INE002A01018. */
  instrumentKey: string;
  name: string | null;
}

const ISIN = /^IN[A-Z0-9]{9}[0-9]$/;

/** NSE cash-market equities by trading symbol. An ordinary share (instrument type EQ) wins over other listings of a symbol. */
export function parseUpstoxInstruments(file: Uint8Array): Map<string, UpstoxEquity> {
  const buf = Buffer.from(file);
  const text = (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString("utf8");
  const rows = JSON.parse(text) as unknown;
  if (!Array.isArray(rows)) throw new Error("Upstox instrument list is not a JSON array");
  const out = new Map<string, UpstoxEquity & { eq: boolean }>();
  for (const r of rows as Array<Record<string, unknown>>) {
    if (!r || r.segment !== "NSE_EQ") continue;
    const symbol = typeof r.trading_symbol === "string" ? r.trading_symbol.trim().toUpperCase() : "";
    const isin = typeof r.isin === "string" ? r.isin.trim().toUpperCase() : "";
    const key = typeof r.instrument_key === "string" ? r.instrument_key : "";
    if (!symbol || !ISIN.test(isin) || !key) continue;
    const eq = r.instrument_type === "EQ";
    const prev = out.get(symbol);
    if (prev && (prev.eq || !eq)) continue;
    out.set(symbol, { symbol, isin, instrumentKey: key, name: typeof r.name === "string" ? r.name : null, eq });
  }
  return new Map([...out].map(([s, { eq: _eq, ...e }]) => [s, e]));
}

export async function fetchUpstoxNseEquities(fetchFn: FetchFn = fetch, url = DEFAULT_UPSTOX_NSE_INSTRUMENTS_URL, timeoutMs = 120_000): Promise<Map<string, UpstoxEquity>> {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Upstox instrument list: HTTP ${res.status}`);
  return parseUpstoxInstruments(new Uint8Array(await res.arrayBuffer()));
}
