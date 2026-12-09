/**
 * Upstox fundamentals answers for a MADE-UP company (Demo Cables Ltd, symbol DEMOCAB, ISIN INEDEMOCAB01) in the
 * shapes Upstox's documentation shows, and a fake fetch that serves them. Synthetic: no real company's figures.
 * Upstox's data is for the account holder's private use, so real answers never go into this repository.
 *
 * The story in the figures: a 1:1 bonus issue with ex-date 2024-10-28. Upstox takes each year from the latest annual
 * report that contains it, so FY22 and FY23 EPS are on the old share basis (10 crore shares) and FY24 onwards on the
 * new one (20 crore shares).
 */
import type { FetchFn } from "../stockscans/oauth.js";

export const DEMO_UPSTOX_ISIN = "INEDEMOCAB01";
export const DEMO_UPSTOX_SYMBOL = "DEMOCAB";
export const DEMO_UPSTOX_TOKEN = "test-token-not-real";
export const DEMO_BONUS = { exDate: "2024-10-28", adjustmentFactor: 0.5, actionType: "BONUS" } as const;

const years = ["Mar 2026", "Mar 2025", "Mar 2024", "Mar 2023", "Mar 2022"];
const series = (values: Array<number | string | null>, labels = years) => values.map((value, i) => ({ period: labels[i]!, value }));
const line = (particular: string, values: Array<number | string | null>) => ({ particular, history: series(values) });

export const demoIncomeYearly = {
  type: "consolidated",
  time_period: "yearly",
  units_in: "crore",
  income_statement: [
    { category: "revenue", history: series([2430, 2125, 1820, 1515, 1312]).map((p) => ({ ...p, change: null })) },
    { category: "operating_profit", history: series([280, 240, 200, 160, 133]) },
    { category: "net_profit", history: series([210, 180, 150, 120, 100]) },
  ],
  full_statement: [
    line("Revenue", [2400, 2100, 1800, 1500, 1300]),
    line("Other Income", [30, 25, 20, 15, 12]),
    line("Total Revenue", [2430, 2125, 1820, 1515, 1312]),
    line("Total Expenses", [2150, 1885, 1620, 1355, 1179]),
    line("Profit Before Tax", [280, 240, 200, 160, 133]),
    line("Tax", [70, 60, 50, 40, 33]),
    line("Profit After Tax", [210, 180, 150, 120, 100]),
    line("EPS - Basic", [10.5, 9.0, 7.5, 12.0, 10.0]),
    line("EPS - Diluted", [10.45, 8.96, 7.47, 11.95, 9.96]),
  ],
};

const quarters = ["Sep 2026", "Jun 2026", "Mar 2026", "Dec 2025", "Sep 2025", "Jun 2025", "Mar 2025", "Dec 2024"];
export const demoIncomeQuarterly = {
  type: "consolidated",
  time_period: "quarterly",
  units_in: "crore",
  income_statement: [
    { category: "revenue", history: series([690, 660, 645, 620, 595, 570, 545, 540], quarters) },
    { category: "operating_profit", history: series([84, 80, 76, 72, 68, 64, 62, 60], quarters) },
    { category: "net_profit", history: series([63, 60, 57, 54, 51, 48, 47, 45], quarters) },
  ],
  full_statement: [],
};

export const demoBalanceSheet = {
  type: "consolidated",
  time_period: "yearly",
  units_in: "crore",
  history: series([2200, 2000, 1800, 1600, 1440]).map((p) => ({ period: p.period, total_asset: p.value, total_liability: null })),
  full_statement: [
    line("Non-Current Assets", [1200, 1100, 1000, 900, 820]),
    line("Current Assets", [1000, 900, 800, 700, 620]),
    line("Total Assets", [2200, 2000, 1800, 1600, 1440]),
    line("Current Liabilities", [600, 560, 520, 480, 450]),
    line("Net Current Asset", [400, 340, 280, 220, 170]),
    line("Non-Current Liabilities", [300, 290, 280, 270, 260]),
    line("Equity Capital", [1300, 1150, 1000, 850, 730]),
    line("Total Equity & Liabilities", [2200, 2000, 1800, 1600, 1440]),
  ],
};

export const demoCashFlow = {
  type: "consolidated",
  time_period: "yearly",
  units_in: "crore",
  cash_flow: [
    { category: "operating", history: series([240, 205, 170, 135, 115]) },
    { category: "investing", history: series([-150, -140, -120, -100, -90]) },
    { category: "financing", history: series([-60, -45, -40, -30, -20]) },
  ],
  full_statement: [
    line("Profit before tax", [280, 240, 200, 160, 133]),
    line("Income before WC changes", [330, 285, 240, 195, 165]),
    line("Change in Assets", [-60, -50, -40, -35, -30]),
    line("Change in Liabilities", [25, 20, 15, 10, 10]),
    line("Change in WC", [-35, -30, -25, -25, -20]),
    line("Cash flow from Operations", [240, 205, 170, 135, 115]),
    line("Cash flow from Investing", [-150, -140, -120, -100, -90]),
    line("Cash flow from Financing", [-60, -45, -40, -30, -20]),
    line("Total Cash Flow", [30, 20, 10, 5, 5]),
    line("Cash (Start of the year)", [120, 100, 90, 85, 80]),
    line("Cash (End of the year)", [150, 120, 100, 90, 85]),
  ],
};

const holdingQuarters = ["Sep 2026", "Jun 2026", "Mar 2026", "Dec 2025"];
export const demoShareHoldings = [
  { category: "promoters", history: series([51.9, 51.9, 52.1, 52.1], holdingQuarters) },
  { category: "fii", history: series([19.4, 19.0, 18.6, 18.2], holdingQuarters) },
  { category: "mutual_funds", history: series([10.3, 10.1, 9.8, 9.5], holdingQuarters) },
  { category: "other_dii", history: series([3.0, 3.0, 3.1, 3.2], holdingQuarters) },
  { category: "retail_and_other", history: series([15.4, 16.0, 16.4, 17.0], holdingQuarters) },
];

export const demoKeyRatios = [
  { name: "P/E", company_value: "22.50", sector_value: "31.20" },
  { name: "P/B", company_value: "4.10", sector_value: "5.00" },
  { name: "ROE", company_value: "17.20%", sector_value: "15.10%" },
  { name: "ROCE", company_value: "21.40%", sector_value: "18.00%" },
  { name: "ROA", company_value: "9.80%", sector_value: "8.10%" },
  { name: "EV/EBITDA", company_value: "14.20", sector_value: "18.50" },
];

export const demoProfile = {
  company_profile: "Demo Cables Ltd is a made-up company used in tests.",
  sector: "Cables - Power",
  sector_market_cap_inr: { value: 1.2, unit: "lakh crore", formatted: "₹1.2 L Cr" },
  sector_market_cap_usd: { value: 14.4, unit: "billion", formatted: "$14.4 B" },
};

/** The last close used with the fixture (Upstox's P/E of 22.5 implies trailing EPS of 11.2). */
export const DEMO_LAST_CLOSE = 252;

export interface FakeUpstoxOptions {
  /** Answers per ISIN; DEMO_UPSTOX_ISIN serves the figures above (consolidated only) by default. */
  companies?: Record<string, Partial<Record<"incomeYearly" | "incomeQuarterly" | "balance" | "cash" | "holdings" | "ratios" | "profile", unknown>>>;
  token?: string;
  /** Answer every request with this HTTP status (e.g. 429 or 401). */
  status?: number;
  /** Every URL requested, in order. */
  seen?: string[];
}

const envelope = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const error = (status: number, code: string, message: string) => envelope(status, { status: "error", errors: [{ errorCode: code, message }] });

/** A fetch that answers like Upstox's fundamentals API for the fixture companies (consolidated statements only). */
export function fakeUpstoxFetch(opts: FakeUpstoxOptions = {}): FetchFn {
  const companies = opts.companies ?? {
    [DEMO_UPSTOX_ISIN]: {
      incomeYearly: demoIncomeYearly, incomeQuarterly: demoIncomeQuarterly, balance: demoBalanceSheet, cash: demoCashFlow,
      holdings: demoShareHoldings, ratios: demoKeyRatios, profile: demoProfile,
    },
  };
  const token = opts.token ?? DEMO_UPSTOX_TOKEN;
  return async (input, init) => {
    const url = new URL(String(input));
    opts.seen?.push(url.pathname + url.search);
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${token}`) return error(401, "UDAPI100050", "Invalid token used to access API");
    if (opts.status) return opts.status === 429 ? error(429, "UDAPI10005", "Too many requests") : error(opts.status, "UDAPI100500", "Something went wrong");
    const m = /^\/v2\/fundamentals\/([^/]+)\/([a-z-]+)$/.exec(url.pathname);
    if (!m) return error(404, "UDAPI100060", "Resource not found");
    const c = companies[decodeURIComponent(m[1]!)];
    if (!c) return error(400, "UDAPI1087", "Invalid ISIN");
    const type = url.searchParams.get("type");
    if (type && type !== "consolidated") return error(400, "UDAPI1088", "No data for this report type");
    const part = ({
      "income-statement": url.searchParams.get("time_period") === "quarterly" ? "incomeQuarterly" : "incomeYearly",
      "balance-sheet": "balance", "cash-flow": "cash", "share-holdings": "holdings", "key-ratios": "ratios", profile: "profile",
    } as const)[m[2]! as "profile"];
    if (!part || c[part] === undefined) return error(400, "UDAPI1088", "No data");
    return envelope(200, { status: "success", data: c[part] });
  };
}
