import type {
  CompanySnapshot,
  DataQualityIssue,
  FundamentalsBundle,
  LenderAssetQuality,
  PeerComparison,
  Provenance,
  ShareholdingPattern,
} from "@fd/core";
import { ProviderResponseError, type ToolCaller } from "../mcp/types.js";
import type { FetchContext } from "../nse/historical.js";
import {
  SNAPSHOT_METRICS,
  parseLenderAssetQuality,
  parsePeersMarkdown,
  parseRatiosMarkdown,
  parseShareholdingMarkdown,
  snapshotFromRatios,
} from "./company.js";
import { parseCorporateEvents, parseLatestResult, type CorporateEvents, type LatestResult } from "./events.js";
import { findTable, parseCsvBlock, parseMarkdownTables, parseNumberCell, tableToRecords } from "./markdown.js";
import { parseStatementsMarkdown, resolveCompanies, type ParsedStatements } from "./statements.js";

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
 * Adapter for the StockScans MCP server. It needs the account holder's own sign-in (OAuth), which the web app
 * connects from Settings (docs/WEB.md, "StockScans"). StockScans' figures never go into the public repository or
 * the public Actions logs.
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

  /** Full line-item statements: up to 12 fiscal years (with TTM) or the last 12 quarters. */
  async getStatements(
    company: string,
    period: "annual" | "quarterly" = "annual",
    source: "consolidated" | "standalone" = "consolidated",
    years = 12,
  ): Promise<ParsedStatements> {
    const args: Record<string, unknown> = { companyKey: company, period, source };
    if (period === "annual") args.years = years;
    const text = await this.text("getFinancialStatements", args);
    return parseStatementsMarkdown(text, this.prov("getFinancialStatements"), company);
  }

  /** Share counts, classification, result dates and the source's valuation medians, for up to 20 companies. */
  async getSnapshots(companies: string[]): Promise<Map<string, CompanySnapshot>> {
    const text = await this.text("getRatios", { companyKeys: companies, metrics: [...SNAPSHOT_METRICS] });
    const names = new Map(resolveCompanies(text).map((c) => [c.ticker, c.name]));
    const prov = this.prov("getRatios");
    const out = new Map<string, CompanySnapshot>();
    for (const [ticker, metrics] of parseRatiosMarkdown(text)) {
      out.set(ticker, snapshotFromRatios(ticker, names.get(ticker) ?? null, metrics, prov));
    }
    return out;
  }

  async getShareholding(company: string, quarters = 8): Promise<ShareholdingPattern> {
    const text = await this.text("getShareholding", { companyKey: company, quarters });
    return parseShareholdingMarkdown(text, this.prov("getShareholding"), company);
  }

  async getPeers(company: string, limit = 10): Promise<PeerComparison> {
    const text = await this.text("getPeers", { companyKey: company, limit });
    return parsePeersMarkdown(text, this.prov("getPeers"), company);
  }

  /** Lender NIM, GNPA, NNPA, CASA and capital adequacy (the source takes these from standalone results). */
  async getLenderAssetQuality(company: string): Promise<LenderAssetQuality | null> {
    const text = await this.text("getFinancials", { companyKeys: [company], period: "annual" });
    return parseLenderAssetQuality(text, this.prov("getFinancials"), company);
  }

  /** The latest declared quarter against the one before and the year-ago one, with links to its filings. */
  async getLatestResult(company: string): Promise<LatestResult> {
    return parseLatestResult(await this.text("getLatestResult", { companyKey: company }), this.prov("getLatestResult"));
  }

  /** Dividends, bonuses, splits, rights, buybacks and results board meetings, newest first, upcoming ones included. */
  async getCorporateEvents(company: string, days = 400, limit = 30): Promise<CorporateEvents> {
    return parseCorporateEvents(await this.text("getCorporateEvents", { companyKey: company, days, limit }), this.prov("getCorporateEvents"));
  }

  /**
   * Everything the fundamental engine reads for one company, in 5–6 calls. Annual statements are required;
   * every other part degrades to null with a WARNING issue, so one failing tool does not lose the rest.
   * With `parallel`, the parts after the annual statements are asked for at once (the caller's rate limiter still
   * paces them): for a person waiting on a page.
   */
  async getFundamentalsBundle(company: string, opts: { parallel?: boolean } = {}): Promise<{ bundle: FundamentalsBundle; issues: DataQualityIssue[] }> {
    const annual = await this.getStatements(company, "annual");
    const symbol = annual.statements.symbol;
    const issues: DataQualityIssue[] = [...annual.issues];
    const optional = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
      try {
        return await fn();
      } catch (err) {
        issues.push({
          entity: "FUNDAMENTAL",
          key: symbol,
          date: null,
          code: "FETCH_FAILED",
          severity: "WARNING",
          message: `${what}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300),
        });
        return null;
      }
    };
    const lender = annual.statements.layout === "BANK" || annual.statements.layout === "NBFC";
    const parts = [
      () => optional("quarterly statements", async () => {
        const q = await this.getStatements(company, "quarterly");
        issues.push(...q.issues);
        return q.statements;
      }),
      () => optional("ratios snapshot", async () => (await this.getSnapshots([symbol])).get(symbol) ?? null),
      () => optional("shareholding", () => this.getShareholding(symbol)),
      () => optional("peers", () => this.getPeers(symbol)),
      () => (lender ? optional("asset quality", () => this.getLenderAssetQuality(symbol)) : Promise.resolve(null)),
    ] as const;
    let got: unknown[];
    if (opts.parallel) got = await Promise.all(parts.map((p) => p()));
    else {
      got = [];
      for (const p of parts) got.push(await p());
    }
    const [quarterly, snapshot, shareholding, peers, assetQuality] = got as [
      FundamentalsBundle["quarterly"],
      FundamentalsBundle["snapshot"],
      FundamentalsBundle["shareholding"],
      FundamentalsBundle["peers"],
      FundamentalsBundle["assetQuality"],
    ];
    return { bundle: { symbol, annual: annual.statements, quarterly, snapshot, shareholding, assetQuality, peers }, issues };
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
