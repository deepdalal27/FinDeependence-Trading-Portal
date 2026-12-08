import type { CorporateAction, DailyBar } from "@fd/core";
import type { ToolCaller } from "@fd/data";
import { openDb, schema, upsertCorporateActions, upsertDailyBars, type DbHandle } from "@fd/db";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alertMessage, runAlerts, runNotify, sendTelegram, type Fetch } from "./alerts.js";
import type { JobDeps } from "./jobs.js";

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
let h: DbHandle;
let deps: JobDeps;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  deps = { db: h.db, bhavcopy: noCalls, live: noCalls, log: () => undefined };
}, 60_000);
afterAll(async () => h?.close());

/** Business days from 2026-09-01. */
function dates(n: number): string[] {
  const out: string[] = [];
  const d = new Date("2026-09-01T00:00:00Z");
  while (out.length < n) {
    if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
const N = 30;
const ds = dates(N);
const SESSION = ds[N - 1]!;
const prov = { source: "NSE_BHAVCOPY_MCP" as const, tool: "test", retrievedAt: "2026-10-20T12:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
/** Flat bars at `price`, then `last` on the final session (or no bar on it when `last` is null). */
function stock(symbol: string, price: number, last: number | null, scale: (i: number) => number = () => 1): DailyBar[] {
  return ds
    .map((date, i) => ({ date, i, close: i === N - 1 ? last : price * scale(i) }))
    .filter((r): r is { date: string; i: number; close: number } => r.close != null)
    .map(({ date, close }) => ({
      symbol, series: "EQ", date, open: close, high: close * 1.002, low: close * 0.998, close, prevClose: null, last: null, volume: 100_000,
      tradedValue: close * 100_000, vwap: null, deliveryQty: null, provenance: prov,
    }));
}

const fakeFetch = () => {
  const calls: Array<{ url: string; body: { chat_id: string; text: string } }> = [];
  const fn: Fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  return { fn, calls };
};

describe("alerts after the daily load", () => {
  beforeAll(async () => {
    // CCC halves on its 20th session (a 1:2 split): stored as published, so earlier bars are twice the later ones
    await upsertDailyBars(h.db, [...stock("AAA", 100, 94), ...stock("BBB", 240, 251), ...stock("CCC", 105, 111, (i) => (i < 20 ? 2 : 1)), ...stock("DDD", 20, null), ...stock("EEE", 50, 40)]);
    const split: CorporateAction = { symbol: "CCC", exDate: ds[20]!, actionType: "SPLIT", purpose: "Split from Rs 10 to Rs 5", adjustmentFactor: 0.5, provenance: prov };
    await upsertCorporateActions(h.db, [split]);
    await h.db.insert(schema.stockScores).values({ symbol: "AAA", date: SESSION, swingStatus: "OK", positionalStatus: "OK", investmentStatus: "INSUFFICIENT_DATA", detail: {} });
    await h.db.insert(schema.portfolioTrades).values([
      { symbol: "AAA", side: "BUY", tradeDate: ds[2]!, quantity: 10, price: 100 },
      { symbol: "CCC", side: "BUY", tradeDate: ds[3]!, quantity: 5, price: 210 },
      { symbol: "EEE", side: "BUY", tradeDate: ds[3]!, quantity: 5, price: 50 },
      { symbol: "EEE", side: "SELL", tradeDate: ds[5]!, quantity: 5, price: 52 }, // sold: its old stop no longer counts
    ]);
    await h.db.insert(schema.holdingPlans).values([
      { symbol: "AAA", stop: 95, target: null, basisDate: ds[2]! },
      { symbol: "CCC", stop: null, target: 220, basisDate: ds[3]! }, // before the split: 110 in today's prices
      { symbol: "EEE", stop: 45, target: null, basisDate: ds[3]! },
    ]);
    const [list] = await h.db.insert(schema.watchlists).values({ name: "Ideas" }).returning({ id: schema.watchlists.id });
    await h.db.insert(schema.watchlistItems).values([
      { watchlistId: list!.id, symbol: "BBB", alertAbove: 250, basisDate: ds[10]! },
      { watchlistId: list!.id, symbol: "DDD", alertBelow: 25, basisDate: ds[10]! }, // no bar on the session: not checked
    ]);
    await h.db.insert(schema.signalLog).values({
      symbol: "AAA", horizon: "SWING", date: SESSION, recommendation: "SELL", previous: "BUY", composite: 30, previousComposite: 62, confidence: 60,
      reference: 94, change: "Buy → Sell; composite 62 → 30",
    });
    const regime = (date: string, label: string) => ({ date, benchmark: "Nifty 50", label, score: 30, sessionsInRegime: 1, report: {} });
    await h.db.insert(schema.marketRegime).values([regime(ds[N - 2]!, "SIDEWAYS"), regime(SESSION, "BEARISH")]);
  });

  it("stores each alert once, in today's share terms, and leaves out stocks with no bar for the session", async () => {
    const first = await runAlerts(deps);
    expect(first).toMatchObject({ status: "SUCCEEDED", session: SESSION, newAlerts: 5 });
    const rows = await h.db.select().from(schema.alertEvents).orderBy(asc(schema.alertEvents.id));
    expect(rows.map((r) => [r.kind, r.symbol, r.severity])).toEqual([
      ["STOP", "AAA", 2],
      ["CALL", "AAA", 2],
      ["REGIME", null, 2],
      ["TARGET", "CCC", 1],
      ["ABOVE", "BBB", 1],
    ]);
    expect(rows.find((r) => r.kind === "TARGET")!.detail).toMatchObject({ level: 110, close: 111 });
    const [list] = await h.db.select().from(schema.watchlists);
    const state = await h.db.select().from(schema.alertState).orderBy(asc(schema.alertState.key));
    expect(state.map((s) => [s.key, s.active, s.level])).toEqual([
      [`ABOVE:${list!.id}:BBB`, true, 250],
      ["STOP:AAA", true, 95],
      ["TARGET:CCC", true, 110],
    ]);

    // the backup run on the same session adds nothing
    expect((await runAlerts(deps)).newAlerts).toBe(0);
    expect(await h.db.$count(schema.alertEvents)).toBe(5);
  });

  it("sends the new alerts in one Telegram message, once", async () => {
    const { fn, calls } = fakeFetch();
    expect(await runNotify(deps, { telegram: null })).toEqual({ telegram: "not set up", sent: 0 });
    expect(await runNotify(deps, { telegram: { token: "123:abc", chatId: "42" }, webUrl: "https://portal.example/", fetch: fn })).toEqual({ telegram: "sent", sent: 5 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.telegram.org/bot123:abc/sendMessage");
    expect(calls[0]!.body.chat_id).toBe("42");
    const text = calls[0]!.body.text;
    expect(text.split("\n")[0]).toMatch(/^FinDeependence: 5 new alerts, close of \d+ Oct 2026$/);
    expect(text).toContain("🔴 AAA closed at or below your stop. Closed at ₹94.00, at or below your stop of ₹95.00 (−1.1%).");
    expect(text).toContain("https://portal.example/alerts");
    expect(await runNotify(deps, { telegram: { token: "123:abc", chatId: "42" }, fetch: fn })).toEqual({ telegram: "nothing new", sent: 0 });
    expect(calls).toHaveLength(1);
  });

  it("sends nothing when Telegram is switched off in Settings", async () => {
    await h.db.insert(schema.userSettings).values({ key: "alerts", value: { telegram: false } });
    const { fn, calls } = fakeFetch();
    expect(await runNotify(deps, { telegram: { token: "t", chatId: "c" }, fetch: fn })).toEqual({ telegram: "off", sent: 0 });
    expect(calls).toHaveLength(0);
    await h.db.delete(schema.userSettings).where(eq(schema.userSettings.key, "alerts"));
  });
});

describe("Telegram messages", () => {
  it("never puts the token in an error", async () => {
    const refuse: Fetch = async () => ({ ok: false, status: 401, json: async () => ({ ok: false, description: "Unauthorized" }) });
    await expect(sendTelegram({ token: "SECRET-TOKEN", chatId: "1" }, "x", refuse)).rejects.toThrow(/^Telegram refused the message \(HTTP 401: Unauthorized\)$/);
    const offline: Fetch = async () => {
      throw new Error("connect failed for https://api.telegram.org/botSECRET-TOKEN/sendMessage");
    };
    await expect(sendTelegram({ token: "SECRET-TOKEN", chatId: "1" }, "x", offline)).rejects.toThrow(/^Telegram could not be reached$/);
  });

  it("lists at most 20 alerts and says how many more there are", () => {
    const alerts = Array.from({ length: 23 }, (_, i) => ({
      id: i, key: `K${i}`, session: "2026-12-08", kind: "VOLUME", symbol: `S${i}`, source: "WATCHLIST", severity: 0, title: `S${i} traded 2.0 times its usual volume`,
      message: "Closed at ₹10.00.", detail: {}, createdAt: "2026-12-08T15:00:00Z",
    }));
    const text = alertMessage(alerts, null);
    expect(text.split("\n")[0]).toBe("FinDeependence: 23 new alerts, close of 8 Dec 2026");
    expect(text.match(/^⚪ /gm)).toHaveLength(20);
    expect(text).toContain("3 more on the Alerts page.");
  });
});
