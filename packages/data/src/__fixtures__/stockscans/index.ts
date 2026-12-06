/**
 * Recorded StockScans MCP responses (2026-12-06), test-only. Statement tables are complete; the shareholding
 * holder list is trimmed. Exported as `@fd/data/fixtures/stockscans` so the engine tests in other packages can
 * parse the real response text end to end.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(here, name), "utf8");

export const STOCKSCANS_FIXTURES = {
  polycabAnnual: read("polycab-statements-annual.md"),
  polycabQuarterly: read("polycab-statements-quarterly.md"),
  polycabShareholding: read("polycab-shareholding.md"),
  polycabPeers: read("polycab-peers.md"),
  hdfcbankAnnual: read("hdfcbank-statements-annual.md"),
  hdfcbankFinancials: read("hdfcbank-financials-annual.md"),
  bajfinanceAnnual: read("bajfinance-statements-annual.md"),
  castrolStandaloneAnnual: read("castrolind-statements-annual-standalone.md"),
  ideaAnnual: read("idea-statements-annual.md"),
  ratiosFiveCompanies: read("ratios-five-companies.md"),
} as const;

/** The retrieval time of these recordings, for provenance in tests. */
export const STOCKSCANS_RECORDED_AT = "2026-12-06T12:50:00.000Z";
