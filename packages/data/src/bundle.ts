/** The stored form of a company's fundamentals (fundamental_bundles.payload), and the closes its valuation needs. */
import { gunzipSync, gzipSync } from "node:zlib";
import type { FundamentalsBundle, IsoDate, ShareAction } from "@fd/core";
import { adjustPriceBars } from "./quality/corporate-actions.js";

/** A month-end close as traded (not adjusted), for the stock's own P/E history. */
export interface MonthEndClose {
  date: IsoDate;
  close: number;
}

export interface BundlePayload {
  v: 1;
  bundle: FundamentalsBundle;
  /** Unadjusted month-end closes up to assembly: the reader adjusts them for splits and bonus issues. */
  monthEnds: MonthEndClose[];
}

/** gzip-compressed JSON in base64: about a quarter of the JSON's size, and plain text in the database. */
export function encodeBundlePayload(bundle: FundamentalsBundle, monthEnds: readonly MonthEndClose[]): string {
  const payload: BundlePayload = { v: 1, bundle, monthEnds: [...monthEnds] };
  return gzipSync(Buffer.from(JSON.stringify(payload)), { level: 9 }).toString("base64");
}

export function decodeBundlePayload(text: string): BundlePayload {
  const payload = JSON.parse(gunzipSync(Buffer.from(text, "base64")).toString("utf8")) as BundlePayload;
  if (payload?.v !== 1 || !payload.bundle) throw new Error("not a fundamentals bundle payload (version 1)");
  return payload;
}

/**
 * Closes for a stock's own P/E history: the month-end closes stored with its fundamentals (as traded, adjusted here
 * for later splits and bonus issues), then the given recent closes (already adjusted).
 */
export function priceHistory(monthEnds: readonly MonthEndClose[], recent: ReadonlyArray<{ date: string; close: number }>, actions: readonly ShareAction[]): Array<{ date: string; close: number }> {
  const first = recent[0]?.date ?? null;
  const older = monthEnds.filter((m) => first == null || m.date < first).map((m) => ({ date: m.date, open: m.close, high: m.close, low: m.close, close: m.close, volume: 0 }));
  return [...adjustPriceBars(older, actions).map((b) => ({ date: b.date, close: b.close })), ...recent];
}
