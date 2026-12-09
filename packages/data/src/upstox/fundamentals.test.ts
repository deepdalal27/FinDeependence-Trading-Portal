import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { UpstoxClient, UpstoxError, tokenExpiry } from "./client.js";
import { assembleUpstoxBundle, croreFactor, layoutFromSector, readUpstoxCompany, upstoxNumber, upstoxPeriodEnd, type UpstoxCompanyRaw } from "./fundamentals.js";
import { parseUpstoxInstruments } from "./instruments.js";
import {
  DEMO_BONUS, DEMO_LAST_CLOSE, DEMO_UPSTOX_ISIN, DEMO_UPSTOX_SYMBOL, DEMO_UPSTOX_TOKEN, demoBalanceSheet, demoCashFlow, demoIncomeQuarterly,
  demoIncomeYearly, demoKeyRatios, demoProfile, demoShareHoldings, fakeUpstoxFetch,
} from "./__fixtures__.js";

const noWait = { minIntervalMs: 0, sleep: async () => {} };
const client = (opts: Parameters<typeof fakeUpstoxFetch>[0] = {}) => new UpstoxClient({ token: DEMO_UPSTOX_TOKEN, fetchFn: fakeUpstoxFetch(opts), ...noWait });

const raw = (over: Partial<UpstoxCompanyRaw> = {}): UpstoxCompanyRaw => ({
  basis: "consolidated", incomeYearly: demoIncomeYearly, incomeQuarterly: demoIncomeQuarterly, balance: demoBalanceSheet, cash: demoCashFlow,
  holdings: demoShareHoldings, ratios: demoKeyRatios, profile: demoProfile, missing: [], ...over,
});
const assemble = (over: Partial<UpstoxCompanyRaw> = {}, actions = [DEMO_BONUS] as Array<{ exDate: string; adjustmentFactor: number; actionType?: string }>) =>
  assembleUpstoxBundle({
    symbol: DEMO_UPSTOX_SYMBOL, companyName: "Demo Cables Ltd", isin: DEMO_UPSTOX_ISIN, raw: raw(over), retrievedAt: "2026-12-09T15:00:00.000Z",
    runId: null, actions, lastClose: DEMO_LAST_CLOSE,
  });

describe("Upstox parsing helpers", () => {
  it("reads period labels, numbers and units as Upstox prints them", () => {
    expect(upstoxPeriodEnd("Mar 2026")).toBe("2026-03-31");
    expect(upstoxPeriodEnd("Feb 2024")).toBe("2024-02-29");
    expect(upstoxPeriodEnd("Sep-26")).toBe("2026-09-30");
    expect(upstoxPeriodEnd("FY26")).toBeNull();
    expect(upstoxNumber("1,234.5")).toBe(1234.5);
    expect(upstoxNumber("+10.53%")).toBe(10.53);
    expect(upstoxNumber("(12.5)")).toBe(-12.5);
    expect(upstoxNumber("-")).toBeNull();
    expect(upstoxNumber("")).toBeNull();
    expect(upstoxNumber(null)).toBeNull();
    expect(croreFactor("crore")).toBe(1);
    expect(croreFactor("Lakhs")).toBe(0.01);
    expect(croreFactor("INR million")).toBe(0.1);
    expect(croreFactor(undefined)).toBeNull();
    expect(croreFactor("gallons")).toBeNull();
  });

  it("calls a company a lender only when its sector says so plainly", () => {
    expect(layoutFromSector("Bank - Private")).toBe("BANK");
    expect(layoutFromSector("Finance - NBFC")).toBe("NBFC");
    expect(layoutFromSector("Finance - Housing")).toBe("NBFC");
    expect(layoutFromSector("Insurance")).toBe("INSURER");
    expect(layoutFromSector("Finance - Stock Broking")).toBe("INDUSTRIAL");
    expect(layoutFromSector("Refineries")).toBe("INDUSTRIAL");
    expect(layoutFromSector(null)).toBe("INDUSTRIAL");
  });

  it("reads the token's expiry from its JWT payload without needing it to be valid", () => {
    const payload = Buffer.from(JSON.stringify({ exp: 1_830_000_000 })).toString("base64url");
    expect(tokenExpiry(`x.${payload}.y`)?.toISOString()).toBe(new Date(1_830_000_000_000).toISOString());
    expect(tokenExpiry("not-a-jwt")).toBeNull();
  });

  it("maps NSE symbols to ISINs from the instrument list, preferring ordinary shares", () => {
    const list = [
      { segment: "NSE_EQ", trading_symbol: "DEMOCAB", isin: DEMO_UPSTOX_ISIN, instrument_key: `NSE_EQ|${DEMO_UPSTOX_ISIN}`, instrument_type: "BE", name: "DEMO CABLES" },
      { segment: "NSE_EQ", trading_symbol: "DEMOCAB", isin: "INEDEMOCAB02", instrument_key: "NSE_EQ|INEDEMOCAB02", instrument_type: "EQ", name: "DEMO CABLES LTD" },
      { segment: "NSE_FO", trading_symbol: "DEMOCAB26DECFUT", isin: null, instrument_key: "NSE_FO|1" },
      { segment: "NSE_EQ", trading_symbol: "BADISIN", isin: "XX123", instrument_key: "NSE_EQ|XX123" },
    ];
    const m = parseUpstoxInstruments(gzipSync(Buffer.from(JSON.stringify(list))));
    expect([...m.keys()]).toEqual(["DEMOCAB"]);
    expect(m.get("DEMOCAB")).toMatchObject({ isin: "INEDEMOCAB02", instrumentKey: "NSE_EQ|INEDEMOCAB02" });
    // Plain (already decompressed) JSON works too.
    expect(parseUpstoxInstruments(Buffer.from(JSON.stringify(list))).size).toBe(1);
  });
});

describe("Upstox client", () => {
  it("sends the token, reads the success envelope and paces requests", async () => {
    const seen: string[] = [];
    const sleeps: number[] = [];
    let t = 0;
    const c = new UpstoxClient({ token: DEMO_UPSTOX_TOKEN, fetchFn: fakeUpstoxFetch({ seen }), minIntervalMs: 1100, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
    const a = await c.get(`/v2/fundamentals/${DEMO_UPSTOX_ISIN}/key-ratios`);
    const b = await c.get(`/v2/fundamentals/${DEMO_UPSTOX_ISIN}/profile`);
    expect(a).toEqual(demoKeyRatios);
    expect(b).toEqual(demoProfile);
    expect(sleeps).toEqual([1100]);
    expect(c.calls).toBe(2);
  });

  it("turns refusals into problems the job can act on", async () => {
    const problem = async (c: UpstoxClient, path = `/v2/fundamentals/${DEMO_UPSTOX_ISIN}/profile`) => {
      try {
        await c.get(path);
        return "ok";
      } catch (e) {
        return e instanceof UpstoxError ? `${e.problem}:${e.code}` : "other";
      }
    };
    expect(await problem(new UpstoxClient({ token: "wrong", fetchFn: fakeUpstoxFetch(), ...noWait }))).toBe("unauthorized:UDAPI100050");
    expect(await problem(client({ status: 429 }))).toBe("rate_limited:UDAPI10005");
    expect(await problem(client(), "/v2/fundamentals/INE000000000/profile")).toBe("not_found:UDAPI1087");
    const flaky = client({ status: 503 });
    expect(await problem(flaky)).toBe("unavailable:UDAPI100500");
    expect(flaky.calls).toBe(2); // one retry
  });
});

describe("reading and assembling a company", () => {
  it("reads seven parts on the consolidated basis", async () => {
    const seen: string[] = [];
    const r = await readUpstoxCompany(client({ seen }), DEMO_UPSTOX_ISIN, new Date("2026-12-09T15:00:00Z"));
    expect(r?.basis).toBe("consolidated");
    expect(r?.missing).toEqual([]);
    expect(seen).toHaveLength(7);
    expect(seen[0]).toBe(`/v2/fundamentals/${DEMO_UPSTOX_ISIN}/income-statement?type=consolidated&time_period=yearly&fs=true`);
  });

  it("gives up after the annual statement when Upstox has nothing for the company", async () => {
    const seen: string[] = [];
    expect(await readUpstoxCompany(client({ seen }), "INE000000000")).toBeNull();
    expect(seen).toHaveLength(2); // consolidated, then standalone
  });

  it("builds fiscal years from the full statements", () => {
    const a = assemble();
    const fy = a.bundle!.annual!;
    expect(fy.periods.map((p) => p.label)).toEqual(["FY22", "FY23", "FY24", "FY25", "FY26"]);
    expect(fy.provenance.source).toBe("UPSTOX_API");
    expect(fy.basis).toBe("CONSOLIDATED");
    expect(a.layout).toBe("INDUSTRIAL");
    const last = fy.periods.at(-1)!.values;
    expect(last).toMatchObject({ revenue: 2400, otherIncome: 30, expenses: 2150, pbt: 280, tax: 70, pat: 210 });
    expect(last).toMatchObject({ totalAssets: 2200, currentAssets: 1000, currentLiabilities: 600, nonCurrentLiabilities: 300, totalEquity: 1300, totalLiabilities: 2200 });
    expect(last).toMatchObject({ cfo: 240, cfi: -150, cff: -60, netCashFlow: 30, workingCapitalChanges: -35, cash: 150 });
    // Not in Upstox's statements: stays missing, never zero.
    expect(last.totalBorrowings).toBeNull();
    expect(last.interest).toBeNull();
    expect(last.operatingProfit).toBeNull();
    expect(fy.periods.at(-1)!.reported["Total Revenue"]).toBe(2430);
    expect(a.unmapped).toContain("income: Total Revenue");
  });

  it("puts every year's EPS on today's share basis after the bonus issue", () => {
    const eps = assemble().bundle!.annual!.periods.map((p) => p.values.eps);
    expect(eps).toEqual([5, 6, 7.5, 9, 10.5]);
    // Without the recorded bonus the jump is unexplained: the older EPS is left out rather than guessed.
    const unexplained = assemble({}, []);
    expect(unexplained.bundle!.annual!.periods.map((p) => p.values.eps)).toEqual([null, null, 7.5, 9, 10.5]);
    expect(unexplained.notes.join(" ")).toContain("no recorded action");
  });

  it("restates EPS for a split after the latest results", () => {
    const split = { exDate: "2026-08-03", adjustmentFactor: 0.2, actionType: "SPLIT" };
    // Upstox's P/E after the split (the price is a fifth, so is EPS): 50.4 / 2.24 = 22.5.
    const a = assembleUpstoxBundle({
      symbol: DEMO_UPSTOX_SYMBOL, companyName: null, isin: DEMO_UPSTOX_ISIN, raw: raw(), retrievedAt: "2026-12-09T15:00:00.000Z", runId: null,
      actions: [DEMO_BONUS, split], lastClose: 50.4,
    });
    expect(a.bundle!.annual!.periods.map((p) => p.values.eps)).toEqual([1, 1.2, 1.5, 1.8, 2.1]);
  });

  it("uses quarterly figures only where the yearly summary matches the statement", () => {
    const q = assemble().bundle!.quarterly!;
    expect(q.periods.map((p) => p.label)).toEqual(["Dec'24", "Mar'25", "Jun'25", "Sep'25", "Dec'25", "Mar'26", "Jun'26", "Sep'26"]);
    const last = q.periods.at(-1)!;
    // operating_profit equals PBT and net_profit equals PAT in the yearly figures; revenue is total income, kept as reported.
    expect(last.values).toMatchObject({ pbt: 84, pat: 63, revenue: null, eps: null });
    expect(last.reported["Total revenue"]).toBe(690);
  });

  it("reads shareholding, ratios and the sector, and publishes no pledge figure", () => {
    const b = assemble().bundle!;
    expect(b.shareholding!.quarters.at(-1)).toMatchObject({ label: "Sep'26", promoterPct: 51.9, fiiPct: 19.4, diiPct: 13.3, publicPct: 15.4, governmentPct: null });
    expect(b.shareholding!.pledge).toEqual({ nowPct: null, quarterAgoPct: null, yearAgoPct: null });
    expect(b.snapshot).toMatchObject({ sector: "Cables - Power", sharesOutstanding: null, marketCapCr: null });
    expect(b.snapshot!.metrics["Upstox P/E"]).toBe(22.5);
    expect(b.snapshot!.metrics["Upstox ROE, sector"]).toBe(15.1);
    expect(assemble().latestPeriod).toBe("2026-09-30");
  });

  it("leaves a statement out when its unit is unknown", () => {
    const a = assemble({ balance: { ...demoBalanceSheet, units_in: "gallons" } });
    expect(a.bundle!.annual!.periods.at(-1)!.values.totalAssets).toBeNull();
    expect(a.notes.join(" ")).toContain('unit "gallons" not known');
  });

  it("takes the equity total from assets less liabilities when the equity line is share capital", () => {
    const capital = demoBalanceSheet.full_statement.map((l) => (l.particular === "Equity Capital" ? { ...l, history: l.history.map((p) => ({ ...p, value: 20 })) } : l));
    const v = assemble({ balance: { ...demoBalanceSheet, full_statement: capital } }).bundle!.annual!.periods.at(-1)!.values;
    expect(v.totalEquity).toBe(1300);
    expect(v.equityCapital).toBe(20);
  });
});
