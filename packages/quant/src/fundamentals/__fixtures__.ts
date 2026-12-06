/** Test helpers: real StockScans bundles parsed from the recorded responses, and small synthetic bundles. */
import {
  emptyStatementValues,
  type CompanyLayout,
  type FundamentalsBundle,
  type Provenance,
  type StatementPeriod,
  type StatementValues,
} from "@fd/core";
import {
  parseLenderAssetQuality,
  parsePeersMarkdown,
  parseRatiosMarkdown,
  parseShareholdingMarkdown,
  parseStatementsMarkdown,
  snapshotFromRatios,
} from "@fd/data";
import { STOCKSCANS_FIXTURES as F, STOCKSCANS_RECORDED_AT } from "@fd/data/fixtures/stockscans";

export const prov = (tool: string, retrievedAt = STOCKSCANS_RECORDED_AT): Provenance => ({
  source: "STOCKSCANS_MCP",
  tool,
  retrievedAt,
  exchangeTimestamp: null,
  ingestionRunId: null,
});

const ratios = parseRatiosMarkdown(F.ratiosFiveCompanies);
const statements = (text: string) => parseStatementsMarkdown(text, prov("getFinancialStatements")).statements;
const snapshot = (symbol: string) => snapshotFromRatios(symbol, null, ratios.get(symbol)!, prov("getRatios"));

export function polycabBundle(): FundamentalsBundle {
  return {
    symbol: "POLYCAB",
    annual: statements(F.polycabAnnual),
    quarterly: statements(F.polycabQuarterly),
    snapshot: snapshot("POLYCAB"),
    shareholding: parseShareholdingMarkdown(F.polycabShareholding, prov("getShareholding")),
    assetQuality: null,
    peers: parsePeersMarkdown(F.polycabPeers, prov("getPeers")),
  };
}

export function realBundle(symbol: "IDEA" | "HDFCBANK" | "BAJFINANCE" | "CASTROLIND"): FundamentalsBundle {
  const text = { IDEA: F.ideaAnnual, HDFCBANK: F.hdfcbankAnnual, BAJFINANCE: F.bajfinanceAnnual, CASTROLIND: F.castrolStandaloneAnnual }[symbol];
  return {
    symbol,
    annual: statements(text),
    quarterly: null,
    snapshot: snapshot(symbol),
    shareholding: null,
    assetQuality: symbol === "HDFCBANK" ? parseLenderAssetQuality(F.hdfcbankFinancials, prov("getFinancials")) : null,
    peers: null,
  };
}

export function fy(label: string, periodEnd: string, values: Partial<StatementValues>): StatementPeriod {
  return { label, kind: "FY", periodEnd, values: { ...emptyStatementValues(), ...values }, reported: {} };
}

/** A plain, healthy industrial company; override fields per test. */
export function healthyYear(label: string, periodEnd: string, scale: number, over: Partial<StatementValues> = {}): StatementPeriod {
  return fy(label, periodEnd, {
    revenue: 1000 * scale, materialCost: 550 * scale, manufacturingCost: 50 * scale, expenses: 820 * scale,
    operatingProfit: 180 * scale, otherIncome: 10 * scale, interest: 10 * scale, depreciation: 30 * scale,
    pbt: 150 * scale, tax: 38 * scale, pat: 112 * scale, eps: 11.2 * scale,
    equityCapital: 100, reserves: 700 * scale, totalBorrowings: 200 * scale, cash: 50 * scale,
    currentAssets: 500 * scale, currentLiabilities: 300 * scale, inventories: 150 * scale, receivables: 120 * scale,
    tradePayables: 90 * scale, totalAssets: 1300 * scale, totalLiabilities: 1300 * scale,
    cfo: 130 * scale, fixedAssetsPurchased: -60 * scale, fixedAssetsSold: 0, dividendsPaid: -30 * scale,
    ...over,
  });
}

export function syntheticBundle(periods: StatementPeriod[], over: Partial<FundamentalsBundle> = {}, layout: CompanyLayout = "INDUSTRIAL"): FundamentalsBundle {
  return {
    symbol: "TEST",
    annual: { symbol: "TEST", companyName: "Test Ltd", sourceKey: null, layout, basis: "CONSOLIDATED", frequency: "ANNUAL", periods, provenance: prov("getFinancialStatements") },
    quarterly: null,
    snapshot: null,
    shareholding: null,
    assetQuality: null,
    peers: null,
    ...over,
  };
}

/** Five healthy fiscal years FY22..FY26 growing 10% a year. */
export function healthyYears(over: Partial<Record<string, Partial<StatementValues>>> = {}): StatementPeriod[] {
  return [22, 23, 24, 25, 26].map((y, i) => healthyYear(`FY${y}`, `20${y}-03-31`, 1.1 ** i, over[`FY${y}`] ?? {}));
}
