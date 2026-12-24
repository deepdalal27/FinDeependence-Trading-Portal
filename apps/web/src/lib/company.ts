import type { FundamentalReport } from "@fd/quant";

/** What /api/company/fundamentals answers: the portal's analysis of the results it has stored for one company. */
export type StoredFundamentalsAnswer =
  | { ok: true; found: true; report: FundamentalReport; price: { close: number; date: string } | null; source: string; assembledAt: string }
  | { ok: true; found: false }
  | { ok: false; message: string };

/** Whose statements a stored bundle holds, as a possessive for a sentence. */
export const BUNDLE_OWNER: Record<string, string> = {
  STOCKSCANS_MCP: "StockScans'",
  UPSTOX_API: "Upstox's",
  DALALOS_API: "DalalOS's",
  NSE_FILINGS: "the company's NSE-filed",
};
