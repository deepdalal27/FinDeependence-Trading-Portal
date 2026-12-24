/**
 * DalalOS financials answers for a MADE-UP company (Demo Cables Ltd, symbol DEMOCAB) in the shape DalalOS's
 * documentation shows, and a fake fetch that serves them. Synthetic: no real company's figures. DalalOS's data is
 * for internal use, so real answers never go into this repository.
 *
 * Amounts in rupees, as DalalOS sends them (₹2,400 crore = 24,000,000,000). The story: a 1:1 bonus issue with
 * ex-date 2025-08-20, so FY24 and FY25 EPS (filed before it) are on the old basis of 10 crore shares and the
 * quarters filed after it on the new basis of 20 crore shares.
 */
import { McpToolError, type ToolCaller } from "../mcp/types.js";
import type { FetchFn } from "../stockscans/oauth.js";

export const DEMO_DALALOS_SYMBOL = "DEMOCAB";
export const DEMO_DALALOS_KEY = "isk_test_not_real";
export const DEMO_DALALOS_BONUS = { exDate: "2025-08-20", adjustmentFactor: 0.5, actionType: "BONUS" } as const;

const CR = 1e7;

const annualPeriod = (end: string, label: string, filed: string, revenue: number, ebitda: number, pat: number, eps: number, equity: number, debt: number, cfo: number, capex: number) => ({
  period_end: end,
  fiscal_label: label,
  filed_at: `${filed}T18:30:00.00`,
  source: "bse-xbrl",
  source_document_url: "https://example.invalid/demo-cables.html",
  income: {
    revenue_from_operations: revenue * CR,
    other_income: 30 * CR,
    ebitda: ebitda * CR,
    finance_costs: 12 * CR,
    depreciation_and_amortisation: 40 * CR,
    profit_before_tax: (ebitda + 30 - 12 - 40) * CR,
    tax_expense: (ebitda + 30 - 12 - 40) * 0.25 * CR,
    net_income: pat * CR,
    net_income_owners: pat * CR,
    eps,
    some_new_line: 5 * CR,
  },
  balance_sheet: {
    total_assets: equity * 1.6 * CR,
    stockholders_equity: equity * CR,
    total_debt: debt * CR,
    cash: 90 * CR,
    current_assets: equity * 0.8 * CR,
    current_liabilities: equity * 0.4 * CR,
    inventories: 300 * CR,
    trade_receivables: 280 * CR,
  },
  cash_flow: { operating_cash_flow: cfo * CR, capex: capex * CR, free_cash_flow: (cfo - capex) * CR },
  ratios: { ebitda_margin: ebitda / revenue, net_margin: pat / revenue },
});

export const demoDalalosAnnual = {
  nse_symbol: DEMO_DALALOS_SYMBOL,
  bse_code: "999999",
  company_type: "general",
  statement_type: "consolidated",
  periods: [
    annualPeriod("2026-03-31", "FY26", "2026-05-10", 2400, 300, 210, 10.5, 1500, 200, 260, 120),
    annualPeriod("2025-03-31", "FY25", "2025-05-12", 2100, 260, 180, 18.0, 1300, 220, 230, 100),
    annualPeriod("2024-03-31", "FY24", "2024-05-14", 1800, 220, 150, 15.0, 1140, 240, 190, 90),
  ],
  ttm: { revenue_from_operations: 2600 * CR, net_income: 228 * CR, eps: 11.4 },
  growth: { revenue: { yoy: 0.1429, cagr_3y: null, latest_period: "2026-03-31" }, net_income: { yoy: 0.1667 } },
};

const quarter = (end: string, filed: string, revenue: number, ebitda: number, pat: number, eps: number, withBalance = false) => ({
  period_end: end,
  fiscal_label: "",
  filed_at: `${filed}T18:30:00.00`,
  source: "bse-xbrl",
  income: { revenue_from_operations: revenue * CR, other_income: 8 * CR, ebitda: ebitda * CR, net_income: pat * CR, net_income_owners: pat * CR, eps },
  ...(withBalance ? { balance_sheet: { total_assets: 2500 * CR, stockholders_equity: 1580 * CR, total_debt: 190 * CR, cash: 95 * CR } } : {}),
  ratios: { ebitda_margin: ebitda / revenue },
});

export const demoDalalosQuarterly = {
  nse_symbol: DEMO_DALALOS_SYMBOL,
  bse_code: "999999",
  company_type: "general",
  statement_type: "consolidated",
  periods: [
    quarter("2026-09-30", "2026-11-05", 690, 86, 63, 3.15, true),
    quarter("2026-06-30", "2026-08-06", 660, 82, 60, 3.0),
    quarter("2026-03-31", "2026-05-10", 645, 80, 57, 2.85, true),
    quarter("2025-12-31", "2026-02-04", 620, 77, 54, 2.7),
    quarter("2025-09-30", "2025-11-06", 595, 74, 51, 2.55, true),
    quarter("2025-06-30", "2025-08-08", 570, 70, 48, 4.8),
  ],
};

export interface FakeDalalosOptions {
  /** Status (and reason_code) for every request. */
  failWith?: { status: number; reasonCode?: string };
  /** Status for the quarterly request only. */
  quarterlyStatus?: number;
  /** Symbols with nothing (404). */
  unknown?: readonly string[];
  /** Quarters on another basis. */
  quarterlyBasis?: string;
  /** A remaining-credits header on every answer. */
  creditsLeft?: number;
  /** Records each URL requested. */
  seen?: string[];
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Serves the Demo Cables answers for any symbol it is not told is unknown, renamed to that symbol. */
export function fakeDalalosFetch(opts: FakeDalalosOptions = {}): FetchFn {
  return async (input, init) => {
    const url = new URL(String(input));
    opts.seen?.push(url.pathname + url.search);
    const headers = opts.creditsLeft != null ? { "x-credits-remaining": String(opts.creditsLeft) } : undefined;
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${DEMO_DALALOS_KEY}`) return json(401, { status: "error", error: "Missing or malformed Bearer token.", reason_code: "unauthorized" });
    if (opts.failWith) return json(opts.failWith.status, { status: "error", error: "refused", reason_code: opts.failWith.reasonCode ?? "bad_request" }, headers);
    const m = /^\/v1\/stocks\/([^/]+)\/financials$/.exec(url.pathname);
    if (!m) return json(404, { status: "error", error: "no route", reason_code: "not_found" });
    const symbol = decodeURIComponent(m[1]!);
    if (opts.unknown?.includes(symbol)) return json(404, { status: "error", error: "unknown company", reason_code: "not_found" });
    const type = url.searchParams.get("period_type");
    if (type === "quarterly" && opts.quarterlyStatus) return json(opts.quarterlyStatus, { status: "error", error: "refused", reason_code: "rate_limited" }, headers);
    const data = type === "quarterly" ? { ...demoDalalosQuarterly, ...(opts.quarterlyBasis ? { statement_type: opts.quarterlyBasis } : {}) } : demoDalalosAnnual;
    return json(200, { status: "success", data: { ...data, nse_symbol: symbol }, freshness: { reason_text: "synthetic" } }, headers);
  };
}

export interface FakeDalalosMcpOptions {
  /** An HTTP status for every call. */
  failStatus?: number;
  /** The reason_code of an error envelope for every call. */
  failReason?: string;
  /** Text to answer with instead of the envelope. */
  text?: string;
  /** Symbols with nothing. */
  unknown?: readonly string[];
  /** What each answer says it cost (left out: it does not say). */
  charged?: number;
  /** Records each call's arguments. */
  seen?: Array<Record<string, unknown>>;
}

/** DalalOS's MCP server for the same made-up company. */
export function fakeDalalosMcp(opts: FakeDalalosMcpOptions = {}): ToolCaller {
  return {
    serverId: "dalalos",
    callTool: async (tool, args) => {
      opts.seen?.push({ tool, ...args });
      if (opts.failStatus) throw new McpToolError("dalalos", tool, "refused", false, opts.failStatus);
      if (opts.text != null) return { text: opts.text, isError: false };
      const refusal = opts.failReason ?? (opts.unknown?.includes(String(args.query)) ? "not_found" : null);
      if (refusal) return { text: JSON.stringify({ status: "error", error: "refused", reason_code: refusal }), isError: true };
      const data = args.period_type === "quarterly" ? demoDalalosQuarterly : demoDalalosAnnual;
      const meta = opts.charged != null ? { meta: { credits_charged: opts.charged } } : {};
      return { text: JSON.stringify({ status: "success", data: { ...data, nse_symbol: args.query }, ...meta }), isError: false };
    },
  };
}
