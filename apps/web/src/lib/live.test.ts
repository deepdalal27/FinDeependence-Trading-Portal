import { describe, expect, it } from "vitest";
import { fromIst } from "@fd/core";
import {
  LIVE_POLL_MS,
  MAX_LIVE_SYMBOLS,
  isNewerThanSession,
  liveFreshness,
  liveQueryString,
  msUntilNextSession,
  parseLiveQuery,
  placeInPlan,
  pollDelay,
  type LiveSnapshot,
} from "./live";

const params = (q: string) => new URLSearchParams(q);
const iso = (y: number, mo: number, d: number, h: number, mi: number, s = 0) => fromIst(y, mo, d, h, mi, s).toISOString();
// Wednesday 9 December 2026
const WED_1230 = fromIst(2026, 12, 9, 12, 30);

describe("parseLiveQuery", () => {
  it("reads symbols and board indices, each once, symbols sorted and upper-cased", () => {
    expect(parseLiveQuery(params("symbols=tcs,M%26M,BAJAJ-AUTO,tcs&indices=Nifty 50,India VIX"))).toEqual({
      symbols: ["BAJAJ-AUTO", "M&M", "TCS"],
      indices: ["Nifty 50", "India VIX"],
    });
  });

  it("refuses what it cannot ask the feed for", () => {
    expect(parseLiveQuery(params(""))).toHaveProperty("error");
    expect(parseLiveQuery(params("symbols=RELIANCE;DROP"))).toHaveProperty("error");
    expect(parseLiveQuery(params("indices=Nifty Imaginary"))).toHaveProperty("error");
    const many = Array.from({ length: MAX_LIVE_SYMBOLS + 1 }, (_, i) => `S${i}`).join(",");
    expect(parseLiveQuery(params(`symbols=${many}`))).toHaveProperty("error");
  });

  it("round-trips the query string the pages build", () => {
    const q = liveQueryString(["tcs", "INFY", "TCS"], ["Nifty Bank"]);
    expect(parseLiveQuery(params(q))).toEqual({ symbols: ["INFY", "TCS"], indices: ["Nifty Bank"] });
  });
});

describe("isNewerThanSession", () => {
  it("is true only for a value from a later IST date than the stored session", () => {
    expect(isNewerThanSession(iso(2026, 12, 9, 12, 28), "2026-12-08")).toBe(true);
    expect(isNewerThanSession(iso(2026, 12, 9, 15, 29), "2026-12-09")).toBe(false);
    // 00:30 IST on the 9th is still the 8th in UTC: the IST date counts
    expect(isNewerThanSession(iso(2026, 12, 9, 0, 30), "2026-12-08")).toBe(true);
    expect(isNewerThanSession(null, "2026-12-08")).toBe(false);
    expect(isNewerThanSession("not a time", "2026-12-08")).toBe(false);
    expect(isNewerThanSession(iso(2026, 12, 9, 12, 28), null)).toBe(true);
  });
});

describe("liveFreshness", () => {
  it("says how far behind the feed is during the session, and never calls it real time", () => {
    expect(liveFreshness(iso(2026, 12, 9, 12, 28), WED_1230)).toEqual({ tone: "live", text: "12:28 IST, delayed about 2 min" });
    expect(liveFreshness(iso(2026, 12, 9, 12, 10), WED_1230)).toEqual({ tone: "lagging", text: "12:10 IST, 20 min behind" });
  });

  it("after the close, names the day's last price as such", () => {
    const evening = fromIst(2026, 12, 9, 18, 0);
    expect(liveFreshness(iso(2026, 12, 9, 15, 29), evening)).toEqual({
      tone: "closed",
      text: "15:29 IST, the day's last price; the official close comes with the evening load",
    });
    expect(liveFreshness(iso(2026, 12, 8, 15, 29), evening).text).toBe("15:29 IST on 8 Dec");
    expect(liveFreshness(null, evening).tone).toBe("unknown");
  });
});

describe("placeInPlan", () => {
  const plan = { stop: 95, entryLow: 100, entryHigh: 104, target1: 115, target2: 125 };

  it("places a price against the stop, the entry zone and the targets", () => {
    expect(placeInPlan(94, plan)).toMatchObject({ place: "STOP", tone: "down" });
    expect(placeInPlan(95, plan).place).toBe("STOP");
    expect(placeInPlan(98, plan)).toMatchObject({ place: "BELOW_ENTRY", text: "2.0% below the entry zone" });
    expect(placeInPlan(102, plan)).toMatchObject({ place: "IN_ENTRY", text: "in the entry zone" });
    expect(placeInPlan(106.08, plan)).toMatchObject({ place: "ABOVE_ENTRY", text: "2.0% above the entry zone" });
    expect(placeInPlan(115, plan).place).toBe("TARGET1");
    expect(placeInPlan(130, plan).place).toBe("TARGET2");
  });

  it("works for a holding's plan, which has no entry zone", () => {
    expect(placeInPlan(110, { stop: 95, entryLow: null, entryHigh: null, target1: 115, target2: null }).place).toBe("BETWEEN");
    expect(placeInPlan(100, { stop: null, entryLow: 100, entryHigh: null, target1: null, target2: null }).place).toBe("IN_ENTRY");
  });
});

describe("when a page asks again", () => {
  const snap = (at: string): LiveSnapshot => ({
    retrievedAt: at,
    quotes: { TCS: { symbol: "TCS", last: 1, change: 0, pctChange: 0, prevClose: 1, open: 1, high: 1, low: 1, volume: 1, at } },
    unpriced: [],
    indices: [],
    error: null,
  });

  it("asks every minute during the session", () => {
    expect(pollDelay(WED_1230, snap(iso(2026, 12, 9, 12, 28)))).toBe(LIVE_POLL_MS);
    expect(pollDelay(WED_1230, null)).toBe(LIVE_POLL_MS);
  });

  it("waits for the next open outside the session, over a weekend too", () => {
    // Wednesday 16:00 -> Thursday 09:16
    expect(pollDelay(fromIst(2026, 12, 9, 16, 0), null)).toBe((17 * 60 + 16) * 60_000);
    // Wednesday 08:00 -> the same day's 09:16
    expect(msUntilNextSession(fromIst(2026, 12, 9, 8, 0))).toBe(76 * 60_000);
    // Friday 20:00 -> Monday 09:16
    expect(msUntilNextSession(fromIst(2026, 12, 11, 20, 0))).toBe((2 * 1440 + 13 * 60 + 16) * 60_000);
    // seconds into the minute are taken off
    expect(msUntilNextSession(fromIst(2026, 12, 9, 8, 0, 30))).toBe(76 * 60_000 - 30_000);
  });

  it("takes a weekday whose values stay on an earlier day half an hour after the open as a holiday", () => {
    const at1000 = fromIst(2026, 12, 9, 10, 0);
    expect(pollDelay(at1000, snap(iso(2026, 12, 8, 15, 29)))).toBe(msUntilNextSession(at1000));
    // just after the open the feed may not have today's values yet
    expect(pollDelay(fromIst(2026, 12, 9, 9, 20), snap(iso(2026, 12, 8, 15, 29)))).toBe(LIVE_POLL_MS);
    // a feed that is down gives no values: keep asking
    expect(pollDelay(at1000, { ...snap(iso(2026, 12, 8, 15, 29)), quotes: {}, error: "down" })).toBe(LIVE_POLL_MS);
  });
});
