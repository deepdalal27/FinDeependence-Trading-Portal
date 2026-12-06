/**
 * Indices tracked by default, by NSE's official historical names (as listed by the bhavcopy MCP's
 * `get_index_snapshot`; checked against a recorded list in tests). An unknown name is recorded as a
 * data-quality issue and skipped, never guessed. SENSEX is a BSE index: not available from NSE's servers.
 *
 * `kind` drives later analytics: "broad" for the market regime, "cap" for size-segment strength,
 * "sector" for sector rotation, "volatility" for risk context.
 */
export type IndexKind = "broad" | "cap" | "sector" | "volatility";

export const BENCHMARK_INDEX = "Nifty 50";

export const TRACKED_INDICES: ReadonlyArray<{ name: string; kind: IndexKind }> = [
  { name: "Nifty 50", kind: "broad" },
  { name: "Nifty Next 50", kind: "broad" },
  { name: "Nifty 100", kind: "broad" },
  { name: "Nifty 200", kind: "broad" },
  { name: "Nifty 500", kind: "broad" },
  { name: "Nifty Total Market", kind: "broad" },
  { name: "NIFTY LargeMidcap 250", kind: "cap" },
  { name: "Nifty Midcap 50", kind: "cap" },
  { name: "NIFTY Midcap 100", kind: "cap" },
  { name: "Nifty Midcap 150", kind: "cap" },
  { name: "Nifty MidSmallcap 400", kind: "cap" },
  { name: "Nifty Smallcap 50", kind: "cap" },
  { name: "NIFTY Smallcap 100", kind: "cap" },
  { name: "Nifty Smallcap 250", kind: "cap" },
  { name: "Nifty Microcap 250", kind: "cap" },
  { name: "Nifty Bank", kind: "sector" },
  { name: "Nifty Private Bank", kind: "sector" },
  { name: "Nifty PSU Bank", kind: "sector" },
  { name: "Nifty Financial Services", kind: "sector" },
  { name: "Nifty NBFC", kind: "sector" },
  { name: "Nifty Insurance", kind: "sector" },
  { name: "Nifty Capital Markets", kind: "sector" },
  { name: "Nifty IT", kind: "sector" },
  { name: "Nifty Auto", kind: "sector" },
  { name: "Nifty FMCG", kind: "sector" },
  { name: "Nifty Pharma", kind: "sector" },
  { name: "Nifty Healthcare Index", kind: "sector" },
  { name: "Nifty Hospitals", kind: "sector" },
  { name: "Nifty Metal", kind: "sector" },
  { name: "Nifty Realty", kind: "sector" },
  { name: "Nifty Energy", kind: "sector" },
  { name: "Nifty Oil & Gas", kind: "sector" },
  { name: "Nifty Power", kind: "sector" },
  { name: "Nifty Media", kind: "sector" },
  { name: "Nifty Consumer Durables", kind: "sector" },
  { name: "Nifty India Consumption", kind: "sector" },
  { name: "Nifty Infrastructure", kind: "sector" },
  { name: "Nifty Construction", kind: "sector" },
  { name: "Nifty Cement", kind: "sector" },
  { name: "Nifty Capital Goods", kind: "sector" },
  { name: "Nifty Chemicals", kind: "sector" },
  { name: "Nifty Commodities", kind: "sector" },
  { name: "Nifty Telecommunications", kind: "sector" },
  { name: "Nifty Retail", kind: "sector" },
  { name: "Nifty India Defence", kind: "sector" },
  { name: "Nifty India Manufacturing", kind: "sector" },
  { name: "Nifty Services Sector", kind: "sector" },
  { name: "Nifty MNC", kind: "sector" },
  { name: "Nifty CPSE", kind: "sector" },
  { name: "Nifty PSE", kind: "sector" },
  { name: "India VIX", kind: "volatility" },
];

export const DEFAULT_INDICES: readonly string[] = TRACKED_INDICES.map((i) => i.name);
