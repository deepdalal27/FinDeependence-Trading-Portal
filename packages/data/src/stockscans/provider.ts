import type { Provenance } from "@fd/core";
import { ProviderResponseError, type ToolCaller } from "../mcp/types.js";
import type { FetchContext } from "../nse/historical.js";
import { findTable, parseCsvBlock, parseMarkdownTables, parseNumberCell, tableToRecords } from "./markdown.js";

export interface AnnualFinancialRow {
  period: string; // "FY26", "TTM", "Q2 FY27"
  revenueCr: number | null;
  revenueGrowthPct: number | null;
  ebitdaCr: number | null;
  opmPct: number | null;
  otherIncomeCr: number | null;
  patCr: number | null;
  npmPct: number | null;
  eps: number | null;
}

export interface BalanceSheetRow {
  period: string;
  totalAssetsCr: number | null;
  equityCr: number | null;
  borrowingsCr: number | null;
  cashCr: number | null;
  workingCapitalCr: number | null;
  netDebtCr: number | null;
  debtToEquity: number | null;
  rocePct: number | null;
  roePct: number | null;
}

export interface CashFlowRow {
  period: string;
  ocfCr: number | null;
  investingCfCr: number | null;
  financingCfCr: number | null;
  capexCr: number | null;
  fcfCr: number | null;
  ocfToPatPct: number | null;
}

export interface CompanyFinancials {
  companyName: string | null;
  companyKey: string | null;
  ticker: string | null;
  /** StockScans' getFinancials summary uses consolidated figures where reported; getFinancialStatements lets callers choose. */
  basis: "AS_REPORTED_SUMMARY";
  pnl: AnnualFinancialRow[];
  balanceSheet: BalanceSheetRow[];
  cashFlow: CashFlowRow[];
  /** Lenders (banks/NBFCs/insurers) use a different layout; parsed tables are returned raw for them. */
  rawTables: ReturnType<typeof parseMarkdownTables>;
  provenance: Provenance;
}

export interface PriceCandle {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

/**
 * Adapter for the StockScans MCP server. Requires the account holder's OAuth access; whether the app's
 * backend may hold that access (and redistribute the data) is an open item — see docs/AUDIT.md.
 */
export class StockScansProvider {
  static readonly SOURCE = "STOCKSCANS_MCP" as const;

  constructor(
    private readonly caller: ToolCaller,
    private readonly ctx: FetchContext = {},
  ) {}

  private prov(tool: string): Provenance {
    return {
      source: StockScansProvider.SOURCE,
      tool,
      retrievedAt: (this.ctx.now?.() ?? new Date()).toISOString(),
      exchangeTimestamp: null,
      ingestionRunId: this.ctx.ingestionRunId ?? null,
    };
  }

  private async text(tool: string, args: Record<string, unknown>): Promise<string> {
    const res = await this.caller.callTool(tool, args);
    if (res.isError) throw new ProviderResponseError(tool, res.text.slice(0, 300));
    return res.text;
  }

  async getAnnualFinancials(company: string): Promise<CompanyFinancials> {
    const text = await this.text("getFinancials", { companyKeys: [company], period: "annual" });
    return parseFinancialsMarkdown(text, this.prov("getFinancials"));
  }

  async getPriceHistory(company: string, tf: "1D" | "1W" | "1M" = "1D", bars = 260): Promise<PriceCandle[]> {
    const text = await this.text("getPriceHistory", { companyKey: company, tf, bars });
    return parsePriceHistoryCsv(text);
  }
}

export function parseFinancialsMarkdown(text: string, provenance: Provenance): CompanyFinancials {
  const resolved = /→\s*(.+?)\s*\(companyKey\s*(\d+),\s*([A-Z0-9&-]+)\)/.exec(text);
  const tables = parseMarkdownTables(text);
  const pnlT = findTable(tables, /profit\s*&\s*loss/i);
  const bsT = findTable(tables, /balance sheet/i);
  const cfT = findTable(tables, /cash flow/i);

  const pnl = pnlT
    ? tableToRecords(pnlT).map((r) => ({
        period: String(r["Period"] ?? ""),
        revenueCr: num(r["Revenue"]),
        revenueGrowthPct: num(r["Growth"]),
        ebitdaCr: num(r["EBITDA"]),
        opmPct: num(r["OPM"]),
        otherIncomeCr: num(r["Other Inc"]),
        patCr: num(r["PAT"]),
        npmPct: num(r["NPM"]),
        eps: num(r["EPS"]),
      }))
    : [];
  const balanceSheet = bsT
    ? tableToRecords(bsT).map((r) => ({
        period: String(r["Period"] ?? ""),
        totalAssetsCr: num(r["Total Assets"]),
        equityCr: num(r["Equity"]),
        borrowingsCr: num(r["Borrowings"]),
        cashCr: num(r["Cash"]),
        workingCapitalCr: num(r["Working Cap"]),
        netDebtCr: num(r["Net Debt"]),
        debtToEquity: num(r["D/E"]),
        rocePct: num(r["ROCE"]),
        roePct: num(r["ROE"]),
      }))
    : [];
  const cashFlow = cfT
    ? tableToRecords(cfT).map((r) => ({
        period: String(r["Period"] ?? ""),
        ocfCr: num(r["OCF"]),
        investingCfCr: num(r["Investing CF"]),
        financingCfCr: num(r["Financing CF"]),
        capexCr: num(r["Capex"]),
        fcfCr: num(r["FCF"]),
        ocfToPatPct: num(r["OCF/PAT"]),
      }))
    : [];
  return {
    companyName: resolved?.[1] ?? null,
    companyKey: resolved?.[2] ?? null,
    ticker: resolved?.[3] ?? null,
    basis: "AS_REPORTED_SUMMARY",
    pnl,
    balanceSheet,
    cashFlow,
    rawTables: tables,
    provenance,
  };
}

export function parsePriceHistoryCsv(text: string): PriceCandle[] {
  const csv = parseCsvBlock(text);
  if (!csv) throw new ProviderResponseError("getPriceHistory", "no CSV block in response");
  return csv.rows.map((r) => ({
    date: r["date"] ?? "",
    open: parseNumberCell(r["open"]),
    high: parseNumberCell(r["high"]),
    low: parseNumberCell(r["low"]),
    close: parseNumberCell(r["close"]),
    volume: parseNumberCell(r["volume"]),
  }));
}

const num = (v: string | number | null | undefined): number | null => (typeof v === "number" ? v : null);
