import type { CorporateAction, DailyBar } from "@fd/core";
import { McpToolError, NseLiveProvider, type ToolCaller } from "@fd/data";
import { openDb, schema, upsertCorporateActions, upsertDailyBars, type DbHandle } from "@fd/db";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alertMessage, runNotify, type Fetch } from "./alerts.js";
import type { JobDeps } from "./jobs.js";
import { inLiveWindow, liveSessionToday, runLiveAlerts } from "./live-alerts.js";

const TODAY = "2026-12-09";
const YESTERDAY = "2026-12-08";

interface FakeQuote {
  last: number;
  prev: number | null;
  /** IST, as the feed writes it. */
  ts?: string;
}

/** NSE's cm-market feed as a fake: quotes by symbol (a missing one answers "not found"), Nifty 50 stamped `indexTs`. */
function feed(quotes: Record<string, FakeQuote>, opts: { indexTs?: string; down?: boolean } = {}) {
  const calls: string[] = [];
  const caller: ToolCaller = {
    serverId: "nse-live",
    callTool: async (name, args) => {
      calls.push(name === "cm_get_stock_quote" ? String(args.symbol) : name);
      if (opts.down) throw new McpToolError("nse-live", name, "connect failed", true);
      if (name === "cm_get_live_indices") {
        const indices = { derivatives: [{ indexName: "NIFTY 50", last: 25938.35, previousClose: 25935.35, timeVal: opts.indexTs ?? "09-Dec-2026 12:52" }] };
        return { text: JSON.stringify({ nseTimestamp: opts.indexTs ?? "09-Dec-2026 12:52:33", updatedAt: "2026-12-09T07:22:40Z", indices }), isError: false };
      }
      const q = quotes[String(args.symbol)];
      if (!q) return { text: JSON.stringify({ error: `Symbol '${String(args.symbol)}' not found` }), isError: false };
      const stock = { symbol: args.symbol, series: "EQ", lastTradedPrice: q.last, preClosePrice: q.prev, latestTimestamp: q.ts ?? "2026-12-09 12:52:26" };
      return { text: JSON.stringify({ updatedAt: "2026-12-09T07:22:40Z", stock }), isError: false };
    },
  };
  return { provider: new NseLiveProvider(caller), calls };
}

const prov = { source: "NSE_BHAVCOPY_MCP" as const, tool: "test", retrievedAt: "2026-12-08T15:20:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
/** Five sessions ending yesterday, closing at `close`. */
function stock(symbol: string, close: number): DailyBar[] {
  return ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", YESTERDAY].map((date) => ({
    symbol, series: "EQ", date, open: close, high: close * 1.01, low: close * 0.99, close, prevClose: null, last: null, volume: 100_000,
    tradedValue: close * 100_000, vwap: null, deliveryQty: null, provenance: prov,
  }));
}

let h: DbHandle;
let deps: JobDeps;
const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };

beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  deps = { db: h.db, bhavcopy: noCalls, live: noCalls, log: () => undefined };
  await upsertDailyBars(h.db, [...stock("AAA", 100), ...stock("BBB", 100), ...stock("CCC", 100), ...stock("DDD", 50), ...stock("EEE", 50), ...stock("FFF", 100)]);
  // FFF splits 1:2 tomorrow: today's stop must not be halved yet
  const split: CorporateAction = { symbol: "FFF", exDate: "2026-12-10", actionType: "SPLIT", purpose: "Split from Rs 10 to Rs 5", adjustmentFactor: 0.5, provenance: prov };
  await upsertCorporateActions(h.db, [split]);
  await h.db.insert(schema.stockScores).values({ symbol: "CCC", date: YESTERDAY, swingStatus: "OK", positionalStatus: "OK", investmentStatus: "INSUFFICIENT_DATA", detail: {} });
  const signal = (symbol: string, horizon: string, recommendation: string, entryLow: number | null, entryHigh: number | null) => ({
    symbol, horizon, date: YESTERDAY, barDate: YESTERDAY, recommendation, entryType: entryLow ? "BREAKOUT" : "HOLDING", entry: entryLow, entryLow, entryHigh,
    stop: 96, target1: 110, target2: 120, since: YESTERDAY, detail: {},
  });
  await h.db.insert(schema.signals).values([
    signal("CCC", "SWING", "BUY", 102, 104),
    signal("CCC", "POSITIONAL", "HOLD", null, null),
    signal("AAA", "SWING", "STRONG_BUY", 101, 102), // held: no entry alert
  ]);
  await h.db.insert(schema.portfolioTrades).values([
    { symbol: "AAA", side: "BUY", tradeDate: "2026-12-02", quantity: 10, price: 100 },
    { symbol: "DDD", side: "BUY", tradeDate: "2026-12-02", quantity: 10, price: 50 },
    { symbol: "FFF", side: "BUY", tradeDate: "2026-12-02", quantity: 10, price: 100 },
  ]);
  await h.db.insert(schema.holdingPlans).values([
    { symbol: "AAA", stop: 95, target: null, basisDate: "2026-12-02" },
    { symbol: "DDD", stop: 45, target: null, basisDate: "2026-12-02" },
    { symbol: "FFF", stop: 90, target: null, basisDate: "2026-12-02" },
  ]);
  const [list] = await h.db.insert(schema.watchlists).values({ name: "Ideas" }).returning({ id: schema.watchlists.id });
  await h.db.insert(schema.watchlistItems).values([
    { watchlistId: list!.id, symbol: "BBB", alertAbove: 105, basisDate: YESTERDAY },
    { watchlistId: list!.id, symbol: "CCC", basisDate: YESTERDAY },
    { watchlistId: list!.id, symbol: "EEE", alertBelow: 48, basisDate: YESTERDAY },
  ]);
  // the end-of-day rules' state: a check during the session must leave it alone
  await h.db.insert(schema.alertState).values({ key: "STOP:AAA", active: false, level: 95, session: YESTERDAY });
}, 60_000);
afterAll(async () => h?.close());

describe("when to check", () => {
  it("checks on weekdays in market hours, with a quarter of an hour after the close for a late run", () => {
    expect(inLiveWindow(new Date("2026-12-09T03:44:00Z"))).toBe(false); // 09:14 IST
    expect(inLiveWindow(new Date("2026-12-09T03:52:00Z"))).toBe(true); // 09:22 IST
    expect(inLiveWindow(new Date("2026-12-09T10:15:00Z"))).toBe(true); // 15:45 IST
    expect(inLiveWindow(new Date("2026-12-09T10:16:00Z"))).toBe(false);
    expect(inLiveWindow(new Date("2026-12-12T06:00:00Z"))).toBe(false); // Saturday
  });

  it("asks the feed whether there is a session today, and stops early otherwise", async () => {
    const now = new Date("2026-12-09T07:23:00Z");
    expect(await liveSessionToday(feed({}).provider, now)).toEqual({ open: true, date: TODAY });
    const evening = feed({});
    expect(await liveSessionToday(evening.provider, new Date("2026-12-09T11:00:00Z"))).toEqual({ open: false, reason: "outside market hours" });
    expect(evening.calls).toEqual([]);
    expect(await liveSessionToday(feed({}, { indexTs: "08-Dec-2026 15:30" }).provider, now)).toMatchObject({ open: false, reason: expect.stringContaining("no session today") });
    expect(await liveSessionToday(feed({}, { down: true }).provider, now)).toEqual({ open: false, reason: "NSE's live feed could not be reached" });
  });
});

describe("alerts during the session", () => {
  const quotes: Record<string, FakeQuote> = {
    AAA: { last: 94.5, prev: 100 }, // stop 95 reached
    BBB: { last: 106, prev: 100 }, // level above 105 reached
    CCC: { last: 103, prev: 100 }, // inside its swing entry zone 102–104
    DDD: { last: 22, prev: 25 }, // NSE's previous close is half the stored one: a split today the database does not know
    FFF: { last: 89, prev: 100 }, // stop 90 (not 45: the split is tomorrow)
    // EEE: the feed does not know it
  };

  it("stores the alerts once, in today's share terms, and leaves the end-of-day state alone", async () => {
    const { provider, calls } = feed(quotes);
    const first = await runLiveAlerts(deps, { provider, date: TODAY });
    expect(first).toMatchObject({ status: "SUCCEEDED", checked: 4, notChecked: 2, newAlerts: 4 });
    // holdings first, then watchlist levels, then entry zones
    expect(calls).toEqual(["AAA", "DDD", "FFF", "BBB", "EEE", "CCC"]);
    const rows = await h.db.select().from(schema.alertEvents).orderBy(asc(schema.alertEvents.id));
    expect(rows.map((r) => [r.key, r.kind, r.symbol, r.severity, r.session])).toEqual([
      ["LIVE:STOP:AAA:2026-12-09", "STOP", "AAA", 2, TODAY],
      ["LIVE:STOP:FFF:2026-12-09", "STOP", "FFF", 2, TODAY],
      ["LIVE:ABOVE:1:BBB:2026-12-09", "ABOVE", "BBB", 1, TODAY],
      ["LIVE:ENTRY:CCC:2026-12-09", "ENTRY", "CCC", 1, TODAY],
    ]);
    expect(rows[0]!.message).toBe("₹94.50 at 12:52 IST (NSE live, delayed), at or below your stop of ₹95.00 (−0.5%). Previous close ₹100.00.");
    expect(rows[1]!.detail).toMatchObject({ live: true, level: 90, price: 89 });
    expect(rows[3]!.detail).toMatchObject({ lists: ["Ideas"], zones: [{ horizon: "SWING", entryLow: 102, entryHigh: 104 }] });
    expect(await h.db.select({ key: schema.alertState.key, active: schema.alertState.active }).from(schema.alertState)).toEqual([{ key: "STOP:AAA", active: false }]);
    const [run] = await h.db.select().from(schema.ingestionRuns).where(eq(schema.ingestionRuns.kind, "live-alerts"));
    expect(run!.stats).toMatchObject({ checked: 4, notChecked: 2, newAlerts: 4, corporateActionGuard: 1, overLimit: 0 });

    // the next check finds the same: nothing new
    expect((await runLiveAlerts(deps, { provider: feed(quotes).provider, date: TODAY })).newAlerts).toBe(0);
    expect(await h.db.$count(schema.alertEvents)).toBe(4);
  });

  it("says in the Telegram message that the prices are live and delayed", async () => {
    const calls: string[] = [];
    const fetchFn: Fetch = async (_url, init) => {
      calls.push((JSON.parse(init.body) as { text: string }).text);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    expect(await runNotify(deps, { telegram: { token: "t", chatId: "c" }, fetch: fetchFn })).toEqual({ telegram: "sent", sent: 4 });
    const lines = calls[0]!.split("\n");
    expect(lines[0]).toBe("FinDeependence: 4 new alerts, during the session of 9 Dec 2026");
    expect(lines).toContain("🔴 AAA fell to your stop during the session. ₹94.50 at 12:52 IST (NSE live, delayed), at or below your stop of ₹95.00 (−0.5%). Previous close ₹100.00.");
    expect(lines.at(-1)).toBe("NSE's live prices, delayed 1–3 minutes; research only, not investment advice.");
  });

  it("checks nothing when the switch is off, and stops asking a feed that is down", async () => {
    await h.db.insert(schema.userSettings).values({ key: "alerts", value: { duringSession: false } });
    const off = feed(quotes);
    expect(await runLiveAlerts(deps, { provider: off.provider, date: TODAY })).toMatchObject({ status: "SUCCEEDED", checked: 0, newAlerts: 0 });
    expect(off.calls).toEqual([]);
    await h.db.delete(schema.userSettings).where(eq(schema.userSettings.key, "alerts"));

    const down = feed(quotes, { down: true });
    expect(await runLiveAlerts(deps, { provider: down.provider, date: TODAY })).toMatchObject({ status: "PARTIAL", checked: 0, notChecked: 6, newAlerts: 0 });
    expect(down.calls.length).toBeLessThanOrEqual(3 * 2); // three stocks, each tried at most twice by the caller's retry
  });
});

describe("Telegram messages mixing the close and the session", () => {
  it("names both sources", () => {
    const base = { kind: "STOP", symbol: "AAA", source: "HOLDING", severity: 2, title: "t", message: "m.", detail: {}, createdAt: "2026-12-09T07:23:00Z" };
    const text = alertMessage([
      { ...base, id: 1, key: "STOP:AAA:2026-12-08", session: YESTERDAY },
      { ...base, id: 2, key: "LIVE:STOP:AAA:2026-12-09", session: TODAY },
    ]);
    expect(text.split("\n")[0]).toBe("FinDeependence: 2 new alerts, 8 Dec 2026 to 9 Dec 2026");
    expect(text.split("\n").at(-1)).toBe("End-of-day data and NSE's live prices (delayed 1–3 minutes); research only, not investment advice.");
  });
});
