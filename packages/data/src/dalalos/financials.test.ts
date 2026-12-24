import { describe, expect, it } from "vitest";
import { DalalosClient, DalalosError } from "./client.js";
import { assembleDalalosBundle, dalalosDate, dalalosNumber, layoutFromCompanyType, readDalalosCompany, type DalalosCompanyRaw } from "./financials.js";
import { DalalosMcpClient } from "./mcp-client.js";
import { DEMO_DALALOS_BONUS, DEMO_DALALOS_KEY, DEMO_DALALOS_SYMBOL, demoDalalosAnnual, demoDalalosQuarterly, fakeDalalosFetch, fakeDalalosMcp, type FakeDalalosMcpOptions, type FakeDalalosOptions } from "./__fixtures__.js";

const noWait = { minIntervalMs: 0, sleep: async () => {} };
const client = (opts: FakeDalalosOptions = {}, apiKey = DEMO_DALALOS_KEY) => new DalalosClient({ apiKey, fetchFn: fakeDalalosFetch(opts), ...noWait });
const assemble = (raw: DalalosCompanyRaw = { annual: demoDalalosAnnual, quarterly: demoDalalosQuarterly }, actions = [DEMO_DALALOS_BONUS] as Array<{ exDate: string; adjustmentFactor: number; actionType?: string }>) =>
  assembleDalalosBundle({ symbol: DEMO_DALALOS_SYMBOL, companyName: "Demo Cables Ltd", raw, retrievedAt: "2026-12-10T15:00:00.000Z", runId: null, actions });

describe("DalalOS parsing helpers", () => {
  it("reads numbers, dates and company types", () => {
    expect(dalalosNumber(1.5)).toBe(1.5);
    expect(dalalosNumber("2.5")).toBe(2.5);
    expect(dalalosNumber("n/a")).toBeNull();
    expect(dalalosNumber(null)).toBeNull();
    expect(dalalosNumber(Number.NaN)).toBeNull();
    expect(dalalosDate("2026-10-08T22:05:59.38")).toBe("2026-10-08");
    expect(dalalosDate("Q2 FY27")).toBeNull();
    expect(layoutFromCompanyType("general")).toBe("INDUSTRIAL");
    expect(layoutFromCompanyType("bank")).toBe("BANK");
    expect(layoutFromCompanyType("nbfc")).toBe("NBFC");
    expect(layoutFromCompanyType("insurance")).toBe("INSURER");
    expect(layoutFromCompanyType(undefined)).toBe("INDUSTRIAL");
  });
});

describe("DalalOS client", () => {
  it("sends the key, counts credits and reads a remaining-credits header", async () => {
    const seen: string[] = [];
    const c = client({ seen, creditsLeft: 47 });
    const raw = await readDalalosCompany(c, DEMO_DALALOS_SYMBOL);
    expect(raw).not.toBeNull();
    expect(seen).toEqual([`/v1/stocks/DEMOCAB/financials?period_type=annual&limit=20`, `/v1/stocks/DEMOCAB/financials?period_type=quarterly&limit=12`]);
    expect([c.calls, c.credits, c.creditsLeft]).toEqual([2, 2, 47]);
  });

  it("a company DalalOS does not know costs no credit and reads as nothing", async () => {
    const c = client({ unknown: ["NOPE"] });
    expect(await readDalalosCompany(c, "NOPE")).toBeNull();
    expect([c.calls, c.credits]).toEqual([1, 0]);
  });

  it("names each refusal", async () => {
    const problem = async (opts: FakeDalalosOptions, key = DEMO_DALALOS_KEY) => {
      try {
        await readDalalosCompany(client(opts, key), DEMO_DALALOS_SYMBOL);
        return null;
      } catch (e) {
        return e instanceof DalalosError ? e.problem : "other";
      }
    };
    expect(await problem({}, "isk_wrong")).toBe("unauthorized");
    expect(await problem({ failWith: { status: 402, reasonCode: "quota_exceeded" } })).toBe("quota_exceeded");
    expect(await problem({ failWith: { status: 403, reasonCode: "surface_not_in_plan" } })).toBe("not_in_plan");
    expect(await problem({ failWith: { status: 429, reasonCode: "rate_limited" } })).toBe("rate_limited");
    expect(await problem({ failWith: { status: 503, reasonCode: "snapshot_unavailable" } })).toBe("unavailable");
    expect(await problem({ quarterlyStatus: 429 })).toBe("rate_limited");
  });

  it("an empty answer (200 with reason_code no_data) is nothing, not an error", async () => {
    const fetchFn = async () => new Response(JSON.stringify({ status: "success", data: null, reason_code: "no_data" }), { status: 200 });
    const c = new DalalosClient({ apiKey: DEMO_DALALOS_KEY, fetchFn, ...noWait });
    expect(await readDalalosCompany(c, DEMO_DALALOS_SYMBOL)).toBeNull();
  });
});

describe("DalalOS MCP client", () => {
  const mcp = (opts: FakeDalalosMcpOptions = {}) => new DalalosMcpClient({ apiKey: DEMO_DALALOS_KEY, caller: fakeDalalosMcp(opts), ...noWait });

  it("reads the same statements as the REST API", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const c = mcp({ seen });
    expect(await readDalalosCompany(c, DEMO_DALALOS_SYMBOL)).toEqual(await readDalalosCompany(client(), DEMO_DALALOS_SYMBOL));
    expect(seen).toEqual([
      { tool: "get_financials", query: "DEMOCAB", period_type: "annual", limit: 20 },
      { tool: "get_financials", query: "DEMOCAB", period_type: "quarterly", limit: 12 },
    ]);
    expect([c.calls, c.credits]).toEqual([2, 2]);
  });

  it("counts what an answer says it cost", async () => {
    const c = mcp({ charged: 2 });
    await readDalalosCompany(c, DEMO_DALALOS_SYMBOL);
    expect(c.credits).toBe(4);
  });

  it("an unknown company costs nothing and reads as nothing", async () => {
    const c = mcp({ unknown: ["NOPE"] });
    expect(await readDalalosCompany(c, "NOPE")).toBeNull();
    expect(c.credits).toBe(0);
  });

  it("names each refusal, and never takes an unfamiliar answer for no data", async () => {
    const problem = async (opts: FakeDalalosMcpOptions) => {
      try {
        await readDalalosCompany(mcp(opts), DEMO_DALALOS_SYMBOL);
        return null;
      } catch (e) {
        return e instanceof DalalosError ? e.problem : "other";
      }
    };
    expect(await problem({ failStatus: 401 })).toBe("unauthorized");
    expect(await problem({ failStatus: 402 })).toBe("quota_exceeded");
    expect(await problem({ failReason: "quota_exceeded" })).toBe("quota_exceeded");
    expect(await problem({ failReason: "surface_not_in_plan" })).toBe("not_in_plan");
    expect(await problem({ failStatus: 429 })).toBe("rate_limited");
    expect(await problem({ failStatus: 503 })).toBe("unavailable");
    expect(await problem({ failReason: "something_new" })).toBe("bad_response");
    expect(await problem({ text: "Demo Cables: revenue 2,400" })).toBe("bad_response");
    expect(await problem({ text: JSON.stringify({ status: "success", data: { rows: [] } }) })).toBe("bad_response");
  });
});

describe("DalalOS bundle", () => {
  it("maps the annual periods into ₹ crore, oldest first", () => {
    const a = assemble();
    const fy = a.bundle!.annual!;
    expect(fy.basis).toBe("CONSOLIDATED");
    expect(fy.layout).toBe("INDUSTRIAL");
    expect(fy.sourceKey).toBe("999999");
    expect(fy.provenance.source).toBe("DALALOS_API");
    expect(fy.periods.map((p) => p.label)).toEqual(["FY24", "FY25", "FY26"]);
    const v = fy.periods.at(-1)!.values;
    expect(v.revenue).toBe(2400);
    expect(v.otherIncome).toBe(30);
    expect(v.operatingProfit).toBe(300);
    expect(v.interest).toBe(12);
    expect(v.depreciation).toBe(40);
    expect(v.pbt).toBe(278);
    expect(v.pat).toBe(210);
    expect(v.totalEquity).toBe(1500);
    expect(v.totalBorrowings).toBe(200);
    expect(v.cfo).toBe(260);
    expect(v.fixedAssetsPurchased).toBe(-120); // an outflow, stored negative
    expect(v.dividendsPaid).toBeNull(); // not published: null, never 0
    expect(fy.periods.at(-1)!.reported["ebitda margin %"]).toBe(12.5);
    expect(a.unmapped).toEqual(["cash_flow.free_cash_flow", "income.some_new_line"]);
    expect(a.latestPeriod).toBe("2026-09-30");
  });

  it("puts EPS filed before the bonus issue on today's share basis", () => {
    const a = assemble();
    expect(a.bundle!.annual!.periods.map((p) => p.values.eps)).toEqual([7.5, 9, 10.5]);
    const q = a.bundle!.quarterly!.periods;
    expect(q.map((p) => p.label)).toEqual(["Jun'25", "Sep'25", "Dec'25", "Mar'26", "Jun'26", "Sep'26"]);
    expect(q[0]!.values.eps).toBe(2.4);
    expect(q.at(-1)!.values.eps).toBe(3.15);
    expect(q.at(-1)!.values.totalEquity).toBe(1580);
    expect(q[4]!.values.totalEquity).toBeNull(); // no balance sheet in a Jun quarter
  });

  it("leaves EPS out when an unrecorded change of share basis makes it disagree", () => {
    const a = assemble(undefined, []);
    const eps = a.bundle!.annual!.periods.map((p) => p.values.eps);
    expect(eps).toEqual([null, null, 10.5]);
    expect(a.notes.some((n) => /annual: EPS of 2 period\(s\) left out/.test(n))).toBe(true);
  });

  it("leaves the quarters out when they are on another basis", () => {
    const fetched = { annual: demoDalalosAnnual, quarterly: { ...demoDalalosQuarterly, statement_type: "standalone" } };
    const a = assemble(fetched);
    expect(a.bundle!.quarterly).toBeNull();
    expect(a.notes).toContain("quarters left out: they are standalone, the annual periods consolidated");
    expect(a.latestPeriod).toBe("2026-03-31");
  });

  it("keeps lenders' borrowings and EBITDA out of the industrial fields", () => {
    const a = assemble({ annual: { ...demoDalalosAnnual, company_type: "bank" }, quarterly: null });
    const v = a.bundle!.annual!.periods.at(-1)!.values;
    expect(a.layout).toBe("BANK");
    expect(v.operatingProfit).toBeNull();
    expect(v.totalBorrowings).toBeNull();
    expect(v.revenue).toBe(2400);
    expect(a.unmapped).toContain("balance_sheet.total_debt");
  });

  it("reads lenders' interest income as revenue and interest expense as interest expended", () => {
    const lenderPeriod = (p: (typeof demoDalalosAnnual.periods)[number]) => {
      const { revenue_from_operations, finance_costs: _f, ...income } = p.income;
      return { ...p, income: { ...income, interest_income: revenue_from_operations, interest_expense: 900 * 1e7, net_interest_income: 1500 * 1e7, provisions: 60 * 1e7 } };
    };
    const annual = { ...demoDalalosAnnual, company_type: "nbfc", periods: demoDalalosAnnual.periods.map(lenderPeriod) };
    const a = assemble({ annual, quarterly: null });
    const v = a.bundle!.annual!.periods.at(-1)!.values;
    expect(a.layout).toBe("NBFC");
    expect([v.revenue, v.interestExpended, v.interest]).toEqual([2400, 900, null]);
    expect(a.bundle!.annual!.periods.at(-1)!.reported["income.net_interest_income"]).toBe(1500);
  });

  it("uses DalalOS's share count when its unit agrees with profit ÷ EPS", () => {
    const withShares = (n: number) => ({
      ...demoDalalosQuarterly,
      periods: demoDalalosQuarterly.periods.map((p, i) => (i === 0 ? { ...p, balance_sheet: { ...p.balance_sheet, shares_outstanding: n } } : p)),
    });
    const shares = (n: number) => assemble({ annual: demoDalalosAnnual, quarterly: withShares(n) }).bundle!.snapshot!;
    expect(shares(201_000_000).sharesOutstanding).toBe(201_000_000); // in shares
    expect(shares(20.1).sharesOutstanding).toBe(201_000_000); // in crore
    expect(shares(2010).sharesOutstanding).toBe(201_000_000); // in lakh
    expect(shares(2010).metrics["Share count (DalalOS)"]).toBe(201_000_000);
    expect(shares(7).sharesOutstanding).toBe(200_000_000); // no unit fits: the implied count
  });

  it("labels DalalOS's own growth figures in the snapshot", () => {
    const m = assemble().bundle!.snapshot!.metrics;
    expect(m["DalalOS revenue growth yoy %"]).toBe(14.29);
    expect(m["DalalOS revenue growth cagr 3y %"]).toBeUndefined();
    expect(m["DalalOS company type"]).toBe("general");
    // 63 crore of profit ÷ ₹3.15 EPS in the latest quarter: 20 crore shares
    expect(assemble().bundle!.snapshot!.sharesOutstanding).toBe(200_000_000);
  });
});
