import { describe, expect, it } from "vitest";
import { DEFAULT_ALERT_SETTINGS } from "./alerts.js";
import { evaluateLiveAlerts, isLiveAlertKey, type LiveAlertInput, type LiveEntryZone, type LivePriceInput } from "./live.js";

const DATE = "2026-12-09";
/** 12:52 IST on 9 Dec 2026. */
const AT = "2026-12-09T07:22:26.000Z";

const price = (last: number, prevClose: number | null = 100, at: string | null = AT): LivePriceInput => ({ last, prevClose, at });

function input(over: Partial<LiveAlertInput> = {}): LiveAlertInput {
  return { date: DATE, settings: { ...DEFAULT_ALERT_SETTINGS }, holdings: [], watch: [], entries: [], prices: new Map(), ...over };
}

const zone = (over: Partial<LiveEntryZone> = {}): LiveEntryZone => ({
  symbol: "BBB", horizon: "SWING", recommendation: "BUY", date: "2026-12-08", entryLow: 102, entryHigh: 104, stop: 96, target1: 110, ...over,
});

describe("alerts during the session", () => {
  it("alerts when a holding first reaches its stop or target during the session", () => {
    const r = evaluateLiveAlerts(input({
      holdings: [
        { symbol: "AAA", stop: 95, target: 120 },
        { symbol: "CCC", stop: 40, target: 60 },
      ],
      prices: new Map([["AAA", price(94.5)], ["CCC", price(61, 55)]]),
    }));
    expect(r.events.map((e) => [e.key, e.kind, e.severity, e.source])).toEqual([
      ["LIVE:STOP:AAA:2026-12-09", "STOP", 2, "HOLDING"],
      ["LIVE:TARGET:CCC:2026-12-09", "TARGET", 1, "HOLDING"],
    ]);
    expect(r.events[0]!.title).toBe("AAA fell to your stop during the session");
    expect(r.events[0]!.message).toBe("₹94.50 at 12:52 IST (NSE live, delayed), at or below your stop of ₹95.00 (−0.5%). Previous close ₹100.00.");
    expect(r.events[1]!.message).toBe("₹61.00 at 12:52 IST (NSE live, delayed), at or above your target of ₹60.00 (+1.7%). Previous close ₹55.00.");
    expect(r.events[0]!.detail).toEqual({ live: true, price: 94.5, at: AT, prevClose: 100, level: 95 });
    expect(r.events.every((e) => isLiveAlertKey(e.key) && e.session === DATE)).toBe(true);
    expect(r.checked).toEqual(["AAA", "CCC"]);
    expect(r.notChecked).toEqual([]);
  });

  it("stays quiet when the previous close was already beyond the level: the end-of-day alert covered it", () => {
    const r = evaluateLiveAlerts(input({ holdings: [{ symbol: "AAA", stop: 95, target: null }], prices: new Map([["AAA", price(93, 94)]]) }));
    expect(r.events).toEqual([]);
    expect(r.checked).toEqual(["AAA"]);
  });

  it("does not check a price from another day, or one without a previous close", () => {
    const r = evaluateLiveAlerts(input({
      holdings: [
        { symbol: "AAA", stop: 95, target: null },
        { symbol: "BBB", stop: 95, target: null },
        { symbol: "CCC", stop: 95, target: null },
        { symbol: "DDD", stop: 95, target: null },
      ],
      // a holiday shows the last session's prices; a feed can leave out the previous close or the time
      prices: new Map([["AAA", price(90, 100, "2026-12-08T09:59:00.000Z")], ["BBB", price(90, null)], ["CCC", price(90, 100, null)]]),
    }));
    expect(r.events).toEqual([]);
    expect(r.checked).toEqual([]);
    expect(r.notChecked).toEqual(["AAA", "BBB", "CCC", "DDD"]);
  });

  it("alerts on watchlist levels, naming the list", () => {
    const r = evaluateLiveAlerts(input({
      watch: [
        { listId: 3, listName: "Ideas", symbol: "BBB", above: 105, below: null },
        { listId: 3, listName: "Ideas", symbol: "EEE", above: null, below: 48 },
        { listId: 4, listName: "Banks", symbol: "FFF", above: 200, below: 150 },
      ],
      prices: new Map([["BBB", price(105.2)], ["EEE", price(47.9, 50)], ["FFF", price(170, 160)]]),
    }));
    expect(r.events.map((e) => [e.key, e.kind, e.source])).toEqual([
      ["LIVE:ABOVE:3:BBB:2026-12-09", "ABOVE", "WATCHLIST"],
      ["LIVE:BELOW:3:EEE:2026-12-09", "BELOW", "WATCHLIST"],
    ]);
    expect(r.events[1]!.message).toBe("₹47.90 at 12:52 IST (NSE live, delayed), at or below your level of ₹48.00 on Ideas. Previous close ₹50.00.");
    expect(r.events[0]!.detail).toMatchObject({ listId: 3, listName: "Ideas", level: 105 });
  });

  it("alerts once per stock when a watched stock enters the entry zone of its buy calls", () => {
    const watch = [{ listId: 3, listName: "Ideas", symbol: "BBB", above: null, below: null }];
    const both = evaluateLiveAlerts(input({
      watch,
      entries: [zone(), zone({ horizon: "POSITIONAL", recommendation: "STRONG_BUY", target1: 115 })],
      prices: new Map([["BBB", price(103)]]),
    }));
    expect(both.events).toHaveLength(1);
    expect(both.events[0]).toMatchObject({ key: "LIVE:ENTRY:BBB:2026-12-09", kind: "ENTRY", source: "WATCHLIST", severity: 1 });
    expect(both.events[0]!.title).toBe("BBB reached the entry zone of its swing and positional buy calls");
    expect(both.events[0]!.message).toBe(
      "₹103.00 at 12:52 IST (NSE live, delayed), inside the entry zone of ₹102.00 to ₹104.00. The call is from the close of 8 Dec and can change at the next close.",
    );
    expect(both.events[0]!.detail).toMatchObject({ lists: ["Ideas"], zones: [{ horizon: "SWING" }, { horizon: "POSITIONAL" }] });

    const one = evaluateLiveAlerts(input({ watch, entries: [zone(), zone({ horizon: "POSITIONAL", entryLow: 98, entryHigh: 101 })], prices: new Map([["BBB", price(102.5)]]) }));
    expect(one.events.map((e) => e.title)).toEqual(["BBB reached the entry zone of its swing buy call"]);
    expect(one.events[0]!.message).toBe(
      "₹102.50 at 12:52 IST (NSE live, delayed), inside the entry zone of ₹102.00 to ₹104.00. Its plan: stop ₹96.00, first target ₹110.00. The call is from the close of 8 Dec and can change at the next close.",
    );

    const two = evaluateLiveAlerts(input({ watch, entries: [zone(), zone({ horizon: "POSITIONAL", entryLow: 103, entryHigh: 106 })], prices: new Map([["BBB", price(103.5)]]) }));
    expect(two.events[0]!.message).toContain("inside the swing entry zone of ₹102.00 to ₹104.00 and the positional entry zone of ₹103.00 to ₹106.00.");
  });

  it("leaves out entry zones the stock already closed in, and stocks that are held", () => {
    const r = evaluateLiveAlerts(input({
      holdings: [{ symbol: "CCC", stop: null, target: null }],
      entries: [zone({ symbol: "BBB" }), zone({ symbol: "CCC" })],
      prices: new Map([["BBB", price(103, 102.5)], ["CCC", price(103)]]),
    }));
    expect(r.events).toEqual([]);
    expect(r.checked).toEqual(["BBB"]);
  });

  it("follows the switches in Settings", () => {
    const base = {
      holdings: [{ symbol: "AAA", stop: 95, target: null }],
      watch: [{ listId: 3, listName: "Ideas", symbol: "BBB", above: 101, below: null }],
      entries: [zone({ symbol: "CCC" })],
      prices: new Map([["AAA", price(94)], ["BBB", price(102)], ["CCC", price(103)]]),
    };
    expect(evaluateLiveAlerts(input({ ...base, settings: { ...DEFAULT_ALERT_SETTINGS, duringSession: false } }))).toEqual({ events: [], checked: [], notChecked: [] });
    const noStops = evaluateLiveAlerts(input({ ...base, settings: { ...DEFAULT_ALERT_SETTINGS, stopsAndTargets: false } }));
    expect(noStops.events.map((e) => e.kind)).toEqual(["ABOVE", "ENTRY"]);
    expect(noStops.checked).toEqual(["BBB", "CCC"]);
    const noLevels = evaluateLiveAlerts(input({ ...base, settings: { ...DEFAULT_ALERT_SETTINGS, watchLevels: false } }));
    expect(noLevels.events.map((e) => e.kind)).toEqual(["STOP", "ENTRY"]);
  });
});
