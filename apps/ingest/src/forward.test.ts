import type { CorporateAction, DailyBar, IndexBar } from "@fd/core";
import type { ToolCaller } from "@fd/data";
import { openDb, readSignalOutcomes, schema, upsertCorporateActions, upsertDailyBars, upsertIndexBars, type DbHandle, type SignalOutcomeRow } from "@fd/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { entryTypeOf, factorAfter, runForward, summarizeOutcomes } from "./forward.js";

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

/** Business days from 2026-01-05. */
function dates(n: number): string[] {
  const out: string[] = [];
  const d = new Date("2026-01-05T00:00:00Z");
  while (out.length < n) {
    if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
const N = 40;
const ds = dates(N);
const prov = { source: "NSE_BHAVCOPY_MCP" as const, tool: "test", retrievedAt: "2026-03-20T12:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
type Ohlc = [number, number, number, number];
const flat = (p: number): Ohlc => [p, p * 1.002, p * 0.998, p];
/** Bars for sessions `from`.. with the given prices, then flat at the last close until `to` (exclusive). */
function stock(symbol: string, rows: Ohlc[], from = 0, to = N): DailyBar[] {
  const all = [...rows];
  while (from + all.length < to) all.push(flat(all.at(-1)![3]));
  return all.map(([open, high, low, close], i) => ({
    symbol, series: "EQ", date: ds[from + i]!, open, high, low, close, prevClose: null, last: null, volume: 100_000, tradedValue: close * 100_000, vwap: null,
    deliveryQty: null, provenance: prov,
  }));
}
const nifty = (): IndexBar[] =>
  ds.map((date, i) => ({ indexName: "Nifty 50", date, open: 20_000 + 10 * i, high: 20_005 + 10 * i, low: 19_995 + 10 * i, close: 20_000 + 10 * i, volume: null, turnoverCr: null, pe: null, pb: null, divYield: null, provenance: prov }));

// A pullback that fills at the top of its zone on the first session, reaches the first target, then the second.
const RUN: Ohlc[] = [flat(102), flat(102), flat(102), flat(102), flat(102), [101, 101.5, 100, 100.2], [100.5, 103, 100.2, 102.5], [103, 107, 102.8, 106.5], [106.6, 113, 106.4, 112.5]];
const PLAN = { entryLow: 99, entryHigh: 100.5, stop: 96, target1: 106, target2: 112 };
type Log = typeof schema.signalLog.$inferInsert;
const log = (symbol: string, horizon: string, day: number, recommendation: string, previous: string | null, plan: Partial<Log> = {}): Log => ({
  symbol, horizon, date: ds[day]!, recommendation, previous, composite: 70, previousComposite: null, confidence: 65, reference: 102, entryType: "PULLBACK",
  ...(recommendation === "BUY" || recommendation === "STRONG_BUY" ? PLAN : {}), change: `${previous ?? "none"} to ${recommendation}`, ...plan,
});

describe("forward (paper) record of new buys", () => {
  let outcomes: Map<string, SignalOutcomeRow>;
  const of = (symbol: string, horizon = "SWING", nth = 0) => [...outcomes.values()].filter((o) => o.symbol === symbol && o.horizon === horizon)[nth];

  beforeAll(async () => {
    const bars: DailyBar[] = [
      ...stock("AAA", RUN),
      ...stock("BBB", [flat(102), flat(102), flat(102), flat(102), flat(102), flat(103), flat(103), flat(103), flat(103), flat(103), flat(103)]),
      ...stock("CCC", [flat(102)]),
      ...stock("DDD", [flat(102), flat(102), flat(102), flat(102), flat(102), [100, 101, 99.5, 100.4], flat(101)]),
      ...stock("GGG", RUN),
      ...stock("HHH", [flat(102), flat(102), flat(102), flat(102), flat(102), [100.2, 100.8, 99.6, 100]]),
      // A 1:2 split on session 6: prices before it are stored as published, twice AAA's; from it on, AAA's.
      ...stock("III", RUN.map((r, i) => (i < 6 ? (r.map((x) => x * 2) as Ohlc) : r))),
      ...stock("KKK", [flat(102), flat(102), flat(102), flat(102), flat(102)], 0, 5), // stops trading after its signal
      ...stock("LLL", [flat(100), flat(100), flat(100), flat(100), flat(100), [100.5, 102, 100, 101.8], [101.9, 108, 101.5, 107.6]]),
    ];
    await upsertDailyBars(h.db, bars);
    await upsertIndexBars(h.db, nifty());
    const split: CorporateAction = { symbol: "III", exDate: ds[6]!, actionType: "SPLIT", purpose: "Split from Rs 10 to Rs 5", adjustmentFactor: 0.5, provenance: prov };
    await upsertCorporateActions(h.db, [split]);
    const x2 = { entryLow: 198, entryHigh: 201, stop: 192, target1: 212, target2: 224, reference: 204 };
    await h.db.insert(schema.signalLog).values([
      log("AAA", "SWING", 1, "HOLD", null), log("AAA", "SWING", 4, "BUY", "HOLD"),
      log("BBB", "SWING", 1, "HOLD", null), log("BBB", "SWING", 4, "BUY", "HOLD"), log("BBB", "SWING", 5, "HOLD", "BUY"),
      // Again on the session its first order expires: that order is gone at the close, so this one counts.
      log("BBB", "SWING", 7, "BUY", "HOLD"),
      log("CCC", "SWING", 1, "HOLD", null), log("CCC", "SWING", N - 1, "BUY", "HOLD"),
      log("DDD", "POSITIONAL", 1, "HOLD", null), log("DDD", "POSITIONAL", 4, "BUY", "HOLD", { target1: 120, target2: 130 }),
      log("DDD", "POSITIONAL", 8, "HOLD", "BUY"), log("DDD", "POSITIONAL", 10, "BUY", "HOLD", { target1: 120, target2: 130 }),
      log("DDD", "SWING", 1, "HOLD", null), log("DDD", "SWING", 10, "BUY", "HOLD", { entryHigh: 101.5, target1: 120, target2: 130 }),
      log("EEE", "SWING", 4, "BUY", null), // a first call
      log("FFF", "SWING", 1, "BUY", null), log("FFF", "SWING", 4, "STRONG_BUY", "BUY"),
      // Two runs on one session: a buy, then back to hold. The session's call is HOLD: no new buy.
      log("GGG", "SWING", 1, "HOLD", null), log("GGG", "SWING", 4, "BUY", "HOLD"), log("GGG", "SWING", 4, "HOLD", "BUY"),
      // Two runs on one session: HOLD to BUY, then BUY to STRONG BUY with another plan. A new buy, with the last plan.
      log("HHH", "SWING", 1, "HOLD", null), log("HHH", "SWING", 4, "BUY", "HOLD"),
      log("HHH", "SWING", 4, "STRONG_BUY", "BUY", { entryLow: 98, entryHigh: 100, stop: 95, target1: 105, target2: 110 }),
      log("III", "SWING", 1, "HOLD", null), log("III", "SWING", 4, "BUY", "HOLD", x2),
      log("KKK", "SWING", 1, "HOLD", null), log("KKK", "SWING", 4, "BUY", "HOLD"),
      // Logged before the entry type was stored: a trigger above the close makes it a breakout.
      log("LLL", "SWING", 1, "HOLD", null), log("LLL", "SWING", 4, "BUY", "HOLD", { entryType: null, reference: 100, entryLow: 101.5, entryHigh: 102, stop: 97.5, target1: 107.5, target2: 113.5 }),
    ]);
    const res = await runForward({ db: h.db, bhavcopy: noCalls, live: noCalls });
    expect(res.status).toBe("SUCCEEDED");
    outcomes = new Map((await readSignalOutcomes(h.db)).map((o) => [`${o.signalLogId}`, o]));
  }, 60_000);

  it("plays a filled buy to its exit with costs, and compares it with Nifty 50 over the same sessions", () => {
    const a = of("AAA")!;
    expect(a).toMatchObject({ status: "CLOSED", final: true, entryDate: ds[5], entryPrice: 100.5, exitDate: ds[8], exitReason: "TARGET2", target1BeforeStop: true, liveUntil: ds[8] });
    // 497 shares sold at 106 and 498 at 112, of 995 bought at 100.5.
    expect(a.grossReturnPct).toBeCloseTo(((497 * 106 + 498 * 112) / (995 * 100.5) - 1) * 100, 6);
    expect(a.netReturnPct!).toBeLessThan(a.grossReturnPct!);
    // From the close before the entry to the exit's close.
    expect(a.benchmarkReturnPct).toBeCloseTo((20_080 / 20_040 - 1) * 100, 6);
  });

  it("counts only sessions whose final call became a buy, and takes that call's plan", () => {
    const tracked = new Set([...outcomes.values()].map((o) => o.symbol));
    expect(tracked.has("EEE")).toBe(false); // a first call
    expect(tracked.has("FFF")).toBe(false); // a buy that became a strong buy
    expect(tracked.has("GGG")).toBe(false); // the session ended on HOLD
    // HHH: the strong buy's plan fills at its limit of 100 (the first plan would have filled at the open, 100.2).
    expect(of("HHH")).toMatchObject({ recommendation: "STRONG_BUY", entryPrice: 100 });
  });

  it("an order that never fills ends with its window; a new buy at that close is taken", () => {
    expect(of("BBB", "SWING", 0)).toMatchObject({ status: "NO_ENTRY", reason: "NOT_FILLED", final: true, liveUntil: ds[7] });
    expect(of("BBB", "SWING", 1)).toMatchObject({ signalDate: ds[7], status: "NO_ENTRY", reason: "NOT_FILLED", liveUntil: ds[10] });
  });

  it("waits while the order can still fill, and gives up on a stock that stopped trading", () => {
    expect(of("CCC")).toMatchObject({ status: "PENDING", final: false, liveUntil: null, asOf: null });
    // Twice the swing fill window (3 sessions) of market sessions without a bar.
    expect(of("KKK")).toMatchObject({ status: "NO_ENTRY", reason: "NO_DATA", final: true, liveUntil: ds[10] });
  });

  it("does not buy a stock again while a trade from an earlier new buy is open; horizons are separate", () => {
    expect(of("DDD", "POSITIONAL", 0)).toMatchObject({ status: "OPEN", final: false, entryPrice: 100, exitDate: null, liveUntil: null, asOf: ds[N - 1] });
    expect(of("DDD", "POSITIONAL", 1)).toMatchObject({ signalDate: ds[10], status: "SKIPPED", final: true });
    expect(of("DDD", "SWING")!.status).not.toBe("SKIPPED");
  });

  it("scales the plan with a split after the signal, so the trade matches the same trade without the split", () => {
    const a = of("AAA")!, s = of("III")!;
    for (const k of ["status", "entryDate", "entryPrice", "exitDate", "exitReason", "grossReturnPct", "netReturnPct", "rMultiple"] as const) expect(s[k]).toEqual(a[k]);
  });

  it("infers the entry type of plans logged before it was stored", () => {
    expect(of("LLL")).toMatchObject({ entryType: "BREAKOUT", entryDate: ds[6] });
    expect(entryTypeOf({ entryType: null, entryLow: 99, reference: 102 })).toBe("PULLBACK");
    expect(entryTypeOf({ entryType: "BREAKOUT", entryLow: 99, reference: 102 })).toBe("BREAKOUT");
    expect(factorAfter([{ exDate: "2026-01-10", adjustmentFactor: 0.5 }, { exDate: "2026-02-10", adjustmentFactor: 0.2 }], "2026-01-10")).toBeCloseTo(0.2, 12);
  });

  it("recomputes only what is not final, and drops a new buy that a later run on its session took back", async () => {
    const before = await readSignalOutcomes(h.db);
    const again = await runForward({ db: h.db, bhavcopy: noCalls, live: noCalls });
    // Not final: CCC (pending) and DDD's positional trade (open).
    expect(again).toMatchObject({ candidates: 2, removed: 0 });
    expect((await readSignalOutcomes(h.db)).map(({ signalLogId, status }) => ({ signalLogId, status }))).toEqual(before.map(({ signalLogId, status }) => ({ signalLogId, status })));

    await h.db.insert(schema.signalLog).values(log("CCC", "SWING", N - 1, "HOLD", "BUY"));
    const third = await runForward({ db: h.db, bhavcopy: noCalls, live: noCalls });
    expect(third).toMatchObject({ candidates: 1, removed: 1 });
    expect((await readSignalOutcomes(h.db)).some((o) => o.symbol === "CCC")).toBe(false);
  });

  it("summarises closed trades, the excess over Nifty 50 and the calibration by confidence", async () => {
    const res = await runForward({ db: h.db, bhavcopy: noCalls, live: noCalls });
    const swing = res.summaries.find((s) => s.horizon === "SWING")!;
    const rows = (await readSignalOutcomes(h.db)).filter((o) => o.horizon === "SWING");
    expect(swing.counts.CLOSED).toBe(rows.filter((o) => o.status === "CLOSED").length);
    expect(swing.closed.trades).toBe(swing.counts.CLOSED);
    expect(swing.excessVsBenchmark.trades).toBe(swing.closed.trades);
    expect(swing.firstSignal).toBe(ds[4]);
    // Fewer than 30 resolved trades in every confidence bucket: no rate is shown.
    expect(swing.calibration.every((b) => b.rate === null)).toBe(true);
    expect(summarizeOutcomes("INVESTMENT", rows).closed.trades).toBe(0);
  });
});
