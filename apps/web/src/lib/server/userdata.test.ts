import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { addDays } from "@fd/core";
import { openDb, schema, type DbHandle } from "@fd/db";
import { DEFAULT_RISK_SETTINGS } from "@fd/quant";
import { buildPortfolio, buildWatchlists } from "@/lib/portfolio";
import type { Db } from "./types";
import * as u from "./userdata";

/** `n` weekdays from `start` (holidays do not matter here). */
function weekdays(start: string, n: number): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); out.length < n; t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const S = weekdays("2025-11-03", 260);
const LAST = S.at(-1)!;
const SPLIT = S[150]!;
const prov = { source: "test", tool: "test", retrievedAt: "2026-12-08T00:00:00Z" };

/** AAA halves at its 2-for-1 split (stored unadjusted); BBB rises 0.1 a session; CCC is flat at 40. */
const closeOf = (symbol: string, i: number) => (symbol === "AAA" ? (i < 150 ? 200 : 100) : symbol === "BBB" ? 50 + 0.1 * i : 40);

let h: DbHandle;
/** The web package sees drizzle's types twice (CommonJS and ESM); at run time they are the same objects. */
let db: Db;

const trade = (raw: Record<string, string>) => u.tradeInput.parse(raw);

beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  db = h.db as unknown as Db;
  await h.db.insert(schema.indexBars).values(S.map((date, i) => ({ indexName: "Nifty 50", date, close: 20000 + 10 * i, ...prov })));
  for (const symbol of ["AAA", "BBB", "CCC"]) {
    await h.db.insert(schema.dailyBars).values(
      S.map((date, i) => {
        const c = closeOf(symbol, i);
        return { symbol, series: "EQ", date, open: c, high: c, low: c, close: c, volume: 1000, ...prov };
      }),
    );
  }
  await h.db.insert(schema.corporateActions).values({ symbol: "AAA", exDate: SPLIT, actionType: "SPLIT", purpose: "Face Value Split From Rs 10 To Rs 5", adjustmentFactor: 0.5, ...prov });
  await h.db.insert(schema.instrumentClassifications).values([
    { symbol: "AAA", validFrom: S[0]!, listed: true, name: "Alpha Ltd", sector: "Information Technology", marketCapCategory: "LARGE", ...prov },
    { symbol: "BBB", validFrom: S[0]!, listed: true, name: "Beta Bank", sector: "Financial Services", marketCapCategory: "MID", ...prov },
  ]);
  await h.db.insert(schema.instruments).values({ exchange: "NSE", symbol: "CCC", name: "Gamma", ...prov });
  const score = { date: LAST, swingStatus: "OK", positionalStatus: "OK", investmentStatus: "INSUFFICIENT_DATA", detail: {} };
  await h.db.insert(schema.stockScores).values([
    { symbol: "AAA", sector: "Information Technology", marketCapCategory: "LARGE", ...score },
    { symbol: "BBB", sector: "Financial Services", marketCapCategory: "MID", ...score },
  ]);
  const signal = { date: LAST, since: LAST, detail: {} };
  await h.db.insert(schema.signals).values([
    { symbol: "AAA", horizon: "SWING", recommendation: "BUY", stop: 94, ...signal },
    { symbol: "AAA", horizon: "POSITIONAL", recommendation: "HOLD", ...signal },
  ]);
}, 60_000);

afterAll(async () => {
  await h?.close();
});

describe("form validation", () => {
  it("reads trades as typed on a contract note", () => {
    expect(trade({ symbol: " nse:aaa ", side: "BUY", date: S[10]!, quantity: "1,000", price: "₹ 1,520.50", charges: "" })).toEqual({
      symbol: "AAA", side: "BUY", date: S[10], quantity: 1000, price: 1520.5, charges: 0, note: null,
    });
    expect(trade({ symbol: "M&M", side: "SELL", date: S[10]!, quantity: "5", price: "10", charges: "20.5", note: "  half  " })).toMatchObject({ symbol: "M&M", charges: 20.5, note: "half" });
  });

  it("says what is wrong with a trade", () => {
    const issue = (raw: Record<string, string | undefined>) => {
      const r = u.tradeInput.safeParse(raw);
      return r.success ? null : u.firstIssue(r.error);
    };
    const ok = { symbol: "AAA", side: "BUY", date: S[10]!, quantity: "10", price: "100" };
    expect(issue(ok)).toBeNull();
    expect(issue({ ...ok, symbol: "AAA BBB" })).toBe("Enter an NSE symbol such as INFY or M&M.");
    expect(issue({ ...ok, side: undefined })).toBe("Choose buy or sell.");
    expect(issue({ ...ok, date: "2026-02-30" })).toBe("Enter a real date.");
    expect(issue({ ...ok, date: "2099-01-01" })).toBe("A trade date cannot be in the future.");
    expect(issue({ ...ok, quantity: "" })).toBe("Enter the quantity.");
    expect(issue({ ...ok, quantity: "2.5" })).toBe("Quantity must be a whole number.");
    expect(issue({ ...ok, price: "abc" })).toBe("Price must be a number.");
    expect(issue({ ...ok, price: "0" })).toMatch(/^Price must be between/);
    expect(issue({ ...ok, charges: "-1" })).toMatch(/^Charges must be between/);
  });

  it("checks stops, alert levels and risk limits", () => {
    expect(u.planInput.safeParse({ symbol: "AAA", stop: "", target: "" }).success).toBe(true);
    const plan = u.planInput.safeParse({ symbol: "AAA", stop: "120", target: "110" });
    expect(plan.success ? null : u.firstIssue(plan.error)).toBe("The stop must be below the target.");
    const alerts = u.itemAlertsInput.safeParse({ watchlistId: "1", symbol: "AAA", above: "100", below: "100" });
    expect(alerts.success ? null : u.firstIssue(alerts.error)).toBe("The lower alert must be below the upper one.");
    const risk = u.riskInput.safeParse({ capital: "", maxPositionPct: "10", maxSectorPct: "25", maxOpenRiskPct: "6", dailyLossLimitPct: "2", maxDrawdownPct: "10", highCorrelation: "0.8" });
    expect(risk.success ? null : u.firstIssue(risk.error)).toBe("Enter the capital.");
    const full = u.riskInput.parse({ capital: "5,00,000", maxPositionPct: "10", maxSectorPct: "25", maxOpenRiskPct: "6", dailyLossLimitPct: "2", maxDrawdownPct: "10", highCorrelation: "0.8" });
    expect(full.capital).toBe(500_000);
    expect(full.riskPerTradePct ?? full.maxParticipationPct).toBeUndefined();
  });
});

describe("trades and plans", () => {
  it("adds trades of stocks the portal knows, and refuses others", async () => {
    expect(await u.addTrade(db, trade({ symbol: "ZZZ", side: "BUY", date: S[10]!, quantity: "1", price: "1" }))).toEqual({
      ok: false, message: "ZZZ is not a stock the portal has data for. Check the NSE symbol.",
    });
    const r = await u.addTrade(db, trade({ symbol: "CCC", side: "BUY", date: S[10]!, quantity: "5", price: "40" }));
    expect(r).toEqual({ ok: true, message: `Added: bought 5 CCC on ${S[10]}.` });
    const [t] = await u.getTrades(db);
    expect(t).toMatchObject({ symbol: "CCC", side: "BUY", date: S[10], quantity: 5, price: 40, charges: 0, note: null });
    expect(await u.deleteTrade(db, t!.id)).toEqual({ ok: true, message: "Trade deleted." });
    expect(await u.deleteTrade(db, t!.id)).toEqual({ ok: false, message: "That trade was already deleted." });
    expect(await u.deleteTrade(db, Number.NaN)).toEqual({ ok: false, message: "No such trade." });
  });

  it("keeps the ledger to its limit", async () => {
    await db.execute(sql`insert into portfolio_trades (symbol, side, trade_date, quantity, price) select 'CCC', 'BUY', ${S[1]}::date, 1, 40 from generate_series(1, ${u.LIMITS.trades})`);
    const r = await u.addTrade(db, trade({ symbol: "CCC", side: "BUY", date: S[10]!, quantity: "1", price: "40" }));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/at most 5,000 trades/);
    await db.execute(sql`delete from portfolio_trades`);
  });

  it("saves a stop and target in the latest session's prices, and clears them", async () => {
    expect((await u.setPlan(db, u.planInput.parse({ symbol: "AAA", stop: "90", target: "" }))).ok).toBe(true);
    expect(await u.getPlans(db)).toEqual([{ symbol: "AAA", stop: 90, target: null, basisDate: LAST }]);
    await u.setPlan(db, u.planInput.parse({ symbol: "AAA", stop: "92", target: "130" }));
    expect(await u.getPlans(db)).toEqual([{ symbol: "AAA", stop: 92, target: 130, basisDate: LAST }]);
    expect(await u.setPlan(db, u.planInput.parse({ symbol: "AAA", stop: "", target: "" }))).toEqual({ ok: true, message: "Cleared the stop and target of AAA." });
    expect(await u.getPlans(db)).toEqual([]);
  });
});

describe("watchlists", () => {
  it("creates, names, fills and deletes lists", async () => {
    const made = await u.createWatchlist(db, "  Breakouts ");
    expect(made).toMatchObject({ ok: true, message: "Created the list Breakouts." });
    const id = made.id!;
    expect(await u.createWatchlist(db, "Breakouts")).toEqual({ ok: false, message: "There is already a list called Breakouts." });
    expect(await u.createWatchlist(db, "   ")).toEqual({ ok: false, message: "Name the list." });
    const other = (await u.createWatchlist(db, "Banks")).id!;
    expect(await u.renameWatchlist(db, other, "Breakouts")).toEqual({ ok: false, message: "There is already a list called Breakouts." });
    expect(await u.renameWatchlist(db, other, "Lenders")).toEqual({ ok: true, message: "Renamed the list to Lenders." });

    expect(await u.addToWatchlist(db, id, "zzz")).toEqual({ ok: false, message: "ZZZ is not a stock the portal has data for. Check the NSE symbol." });
    expect(await u.addToWatchlist(db, id, "aaa")).toEqual({ ok: true, message: "Added AAA to Breakouts." });
    expect(await u.addToWatchlist(db, id, "AAA")).toEqual({ ok: false, message: "AAA is already on Breakouts." });
    expect(await u.addToWatchlist(db, 999_999, "AAA")).toEqual({ ok: false, message: "No such list." });
    await u.addToWatchlist(db, id, "BBB");

    const alerts = u.itemAlertsInput.parse({ watchlistId: String(id), symbol: "AAA", above: "1,05,000", below: "" });
    expect(await u.setItemAlerts(db, alerts)).toEqual({ ok: true, message: "Saved the alert levels of AAA." });
    const lists = await u.getWatchlists(db);
    expect(lists.map((l) => l.name)).toEqual(["Breakouts", "Lenders"]);
    expect(lists[0]!.items.find((i) => i.symbol === "AAA")).toMatchObject({ alertAbove: 105_000, alertBelow: null, basisDate: LAST });

    expect(await u.removeFromWatchlist(db, id, "BBB")).toEqual({ ok: true, message: "Removed BBB." });
    expect(await u.removeFromWatchlist(db, id, "BBB")).toEqual({ ok: false, message: "BBB was not on the list." });
    expect(await u.deleteWatchlist(db, other)).toEqual({ ok: true, message: "Deleted the list Lenders." });
  });

  it("puts alert levels set before a split in today's prices", async () => {
    const [list] = await u.getWatchlists(db);
    // A level of 190 set before the 2-for-1 split is 95 today; the stock closes at 100, so it has been reached.
    await db.execute(sql`update watchlist_items set alert_above = 190, alert_below = 150, basis_date = ${S[140]}::date where symbol = 'AAA'`);
    const views = buildWatchlists(await u.readWatchlistData(db));
    const aaa = views.find((l) => l.id === list!.id)!.items.find((i) => i.symbol === "AAA")!;
    expect(aaa).toMatchObject({
      close: 100, closeDate: LAST, stale: false, dayChangePct: 0, monthChangePct: 0, alertAbove: 95, alertBelow: 75,
      aboveReached: true, belowReached: false, swing: "BUY", positional: "HOLD", name: "Alpha Ltd",
    });
  });
});

describe("risk settings", () => {
  it("starts from the defaults, saves over them and resets", async () => {
    expect(await u.getRiskSettings(db)).toEqual({ settings: DEFAULT_RISK_SETTINGS, saved: false });
    const input = u.riskInput.parse({ capital: "5,00,000", maxPositionPct: "20", maxSectorPct: "40", maxOpenRiskPct: "8", dailyLossLimitPct: "3", maxDrawdownPct: "15", highCorrelation: "0.75" });
    expect(await u.saveRiskSettings(db, input)).toEqual({ ok: true, message: "Saved the risk settings." });
    const { settings, saved } = await u.getRiskSettings(db);
    expect(saved).toBe(true);
    expect(settings).toEqual({ ...DEFAULT_RISK_SETTINGS, capital: 500_000, maxPositionPct: 20, maxSectorPct: 40, maxOpenRiskPct: 8, dailyLossLimitPct: 3, maxDrawdownPct: 15, highCorrelation: 0.75 });
    await u.resetRiskSettings(db);
    expect((await u.getRiskSettings(db)).saved).toBe(false);
  });
});

describe("the portfolio page's data", () => {
  it("reads each stock's closes over the sessions it was held, and values the portfolio in today's shares", async () => {
    const add = async (raw: Record<string, string>) => expect((await u.addTrade(db, trade(raw))).ok).toBe(true);
    await add({ symbol: "AAA", side: "BUY", date: S[100]!, quantity: "10", price: "200", charges: "20" });
    await add({ symbol: "AAA", side: "BUY", date: S[200]!, quantity: "10", price: "100" });
    await add({ symbol: "BBB", side: "BUY", date: S[120]!, quantity: "100", price: "62" });
    await add({ symbol: "BBB", side: "SELL", date: S[220]!, quantity: "50", price: "73", charges: "10" });
    await add({ symbol: "CCC", side: "BUY", date: S[50]!, quantity: "10", price: "40" });
    await add({ symbol: "CCC", side: "SELL", date: S[60]!, quantity: "10", price: "45" });
    // A stop of 180 set before the split is 90 in today's prices.
    await db.execute(sql`insert into holding_plans (symbol, stop, target, basis_date) values ('AAA', 180, null, ${S[140]}::date)`);

    const data = await u.readPortfolioData(db);
    expect(data.session).toBe(LAST);
    expect(data.historyFrom).toBe(S[50]);
    // CCC was sold: only its held sessions are read. AAA and BBB are held: from their first trades, or the last 200
    // days for the correlations, whichever is earlier.
    expect(data.closes.get("CCC")?.map((c) => c.date)).toEqual(S.slice(50, 61));
    const corrFrom = addDays(LAST, -u.CORRELATION_DAYS);
    const firstRead = (first: string) => S.find((d) => d >= (first < corrFrom ? first : corrFrom));
    expect(data.closes.get("AAA")?.[0]?.date).toBe(firstRead(S[100]!));
    expect(data.closes.get("BBB")?.[0]?.date).toBe(firstRead(S[120]!));
    expect(data.closes.get("BBB")?.at(-1)?.date).toBe(LAST);
    expect(data.nifty[0]?.date).toBe(S[50]);

    const v = buildPortfolio(data);
    const aaa = v.holdings.find((x) => x.symbol === "AAA")!;
    // 10 bought at 200 before the split are 20 at 100 today; with the later 10 at 100 and ₹20 of charges.
    expect(aaa).toMatchObject({ shares: 30, close: 100, stale: false, stop: 90, belowStop: false, swing: "BUY", positional: "HOLD", sector: "Information Technology" });
    expect(aaa.averageCost).toBeCloseTo(3020 / 30, 9);
    expect(aaa.unrealised).toBeCloseTo(3000 - 3020, 9);
    expect(aaa.riskToStop).toBeCloseTo(30 * 10, 9);
    const bbb = v.holdings.find((x) => x.symbol === "BBB")!;
    expect(bbb.shares).toBe(50);
    expect(bbb.close).toBeCloseTo(50 + 0.1 * 259, 9);
    expect(bbb.dayChangePct).toBeCloseTo((100 * 0.1) / (50 + 0.1 * 258), 9);
    expect(v.closed).toEqual([{ symbol: "CCC", name: null, realised: 50 }]);
    expect(v.summary.realised).toBeCloseTo(50 + 50 * (73 - 62) - 10, 9);
    expect(v.summary.total).toBeCloseTo(v.summary.cash + v.summary.holdingsValue, 6);
    expect(v.summary.total - v.summary.capital).toBeCloseTo(v.summary.pnl, 6);
    expect(v.curve).toHaveLength(260 - 50);
    expect(v.curve.at(-1)!.value).toBeCloseTo(v.summary.total, 6);
    expect(v.breaches.map((b) => b.code)).toEqual(["NO_STOP"]);
    expect(v.issues).toEqual([]);
    expect(v.trades[0]).toMatchObject({ symbol: "BBB", side: "SELL", date: S[220] });
    expect(v.trades.find((t) => t.date === S[100])).toMatchObject({ quantity: 10, price: 200, factor: 0.5, adjustedQuantity: 20, adjustedPrice: 100 });
  });

  it("knows when the tables exist", async () => {
    expect(await u.userTablesReady(db)).toBe(true);
  });
});
