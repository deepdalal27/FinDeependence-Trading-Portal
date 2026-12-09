/**
 * What the StockScans panel on a stock page receives from /api/stockscans/company. Shared by the server and the
 * browser. The figures are StockScans', read through the user's own login when they ask, and not stored
 * (docs/WEB.md, "StockScans").
 */
import type { CorporateEvents, LatestResult } from "@fd/data/stockscans";
import type { FundamentalReport } from "@fd/quant";

export type { CorporateEvents, LatestResult };

export type StockScansProblem =
  /** The portal session ended. */
  | "signed_out"
  /** StockScans is not connected yet (Settings). */
  | "not_connected"
  /** StockScans no longer accepts the connection: connect again. */
  | "reconnect"
  /** StockScans' daily limit for the account is used up. */
  | "limit"
  /** Too many reads in the last minute from this portal. */
  | "busy"
  /** StockScans does not know the company. */
  | "not_found"
  /** The connection's table is not in the database yet (the next data load adds it). */
  | "not_ready"
  /** StockScans would not register the portal as an app that may connect. */
  | "refused"
  /** StockScans could not be reached, or answered with something unreadable. */
  | "unavailable";

export interface StockScansRead {
  ok: true;
  symbol: string;
  companyName: string | null;
  /** The company's page on stockscans.in. */
  link: string | null;
  /** When StockScans was read (ISO). */
  readAt: string;
  result: LatestResult | null;
  events: CorporateEvents | null;
  /** The portal's own analysis of StockScans' statements, at `price`. */
  report: FundamentalReport | null;
  /** The stored close the valuation used: NSE's end-of-day close as traded (not adjusted). */
  price: { close: number; date: string } | null;
  /** Parts that could not be read, in words. */
  gaps: string[];
}

export interface StockScansFailure {
  ok: false;
  problem: StockScansProblem;
  message: string;
}

export type StockScansAnswer = StockScansRead | StockScansFailure;

/** How a connect or disconnect ended, passed back to Settings in ?stockscans=. */
export const CONNECT_OUTCOMES = {
  connected: "StockScans is connected. Open any stock and choose “Read from StockScans”.",
  disconnected: "StockScans is disconnected, and the portal asked StockScans to withdraw its access.",
  denied: "StockScans was not connected: access was not allowed on StockScans' page.",
  expired: "The connection took too long or was started elsewhere. Choose “Connect StockScans” again.",
  failed: "StockScans could not be connected just now. Try again in a few minutes.",
  unavailable: "StockScans' sign-in could not be reached just now. Try again in a few minutes.",
  not_ready: "The portal's database is not ready for connections yet: the next data load (weekdays after 20:47 IST) adds the table.",
  refused: "StockScans does not let this portal connect yet: it accepts only the apps it lists. The StockScans team can allow the portal's address below.",
} as const;

export type ConnectOutcome = keyof typeof CONNECT_OUTCOMES;

export const isConnectOutcome = (v: unknown): v is ConnectOutcome => typeof v === "string" && Object.hasOwn(CONNECT_OUTCOMES, v);

/** The connect route's answer: StockScans' sign-in address to open, or why there is none. */
export type ConnectStart = { url: string } | { outcome: ConnectOutcome | "signed_out"; detail?: string };
