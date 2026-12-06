/**
 * Indices tracked by default. Names are NSE's official historical names as accepted by the bhavcopy MCP
 * (`get_index_snapshot` lists every valid name). An unknown name is recorded as a data-quality issue
 * and skipped, never guessed. SENSEX is a BSE index and is not available from the NSE servers.
 */
export const BENCHMARK_INDEX = "Nifty 50";

export const DEFAULT_INDICES = [
  "Nifty 50",
  "Nifty Next 50",
  "Nifty 100",
  "Nifty 200",
  "Nifty 500",
  "Nifty Midcap 100",
  "Nifty Midcap 150",
  "Nifty Smallcap 100",
  "Nifty Smallcap 250",
  "Nifty Microcap 250",
  "Nifty Bank",
  "Nifty Financial Services",
  "Nifty IT",
  "Nifty Auto",
  "Nifty FMCG",
  "Nifty Pharma",
  "Nifty Healthcare Index",
  "Nifty Metal",
  "Nifty Realty",
  "Nifty Energy",
  "Nifty Oil & Gas",
  "Nifty Media",
  "Nifty PSU Bank",
  "Nifty Private Bank",
  "Nifty Consumer Durables",
  "Nifty India Consumption",
  "Nifty Infrastructure",
  "Nifty Commodities",
  "Nifty CPSE",
  "Nifty PSE",
  "India VIX",
] as const;
